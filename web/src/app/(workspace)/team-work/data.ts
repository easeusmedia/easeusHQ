import { prisma } from "@/lib/prisma";
import { IN_PROGRESS, LIVE_TASK, LIVE_WORK_TASK, PART_DONE, workflowOf, type TaskStatus, type Workflow } from "@/lib/workflow";
import { STAGE, parseDateChange, stageLabel, type DateKind } from "@/lib/stages";
import { WORK_TASK_STAGE } from "@/lib/workTaskStages";
import { pageOfDone, stagePhases, startOf } from "@/lib/history";
import { taskRecord } from "@/lib/taskTrack";
import { finishedAt } from "@/lib/delivered";
import { dayOf } from "@/lib/editorKpi";
import { finishedLate, handoffUnknown } from "@/lib/due";
import { worksTheBoard } from "@/lib/scope";
import { projectLabel } from "@/lib/projectOrder";

// What Team work reads: everyone's current tasks, a person's finished ones
// a page at a time, and one task's overview when it's opened. Lean selects
// throughout, and a task's activity trail only for the tasks being shown.

// A task as its row shows it, whichever kind it is
export type WorkCard = {
  kind: "task" | "work";
  id: string;
  title: string;
  // what kind of work it is, for its icon: a to-do is "todo" whichever kind it is
  workflow: Workflow;
  // the client and project, or "Admin tasks", as Home names them
  where: string;
  // the client's name, or null for someone's own work
  client: string | null;
  // where it stands, for work still open
  stage: { label: string; pill: string } | null;
  start: string;
  // when it was finished, for finished work
  end: string | null;
  // yyyy-mm-dd, for work still open
  due: string | null;
  // finished after its due date, as History scored it (lib/history onTime):
  // client work by when it reached the client
  late: boolean;
};

const PROJECT = { select: { name: true, type: true, client: { select: { name: true } } } } as const;
const TASK = { id: true, title: true, status: true, workflow: true, createdAt: true, updatedAt: true, dueDate: true, handedOffAt: true, project: PROJECT } as const;
const TODO = { id: true, title: true, status: true, createdAt: true, completedAt: true, updatedAt: true, dueDate: true, project: PROJECT } as const;

type Project = { name: string; type: string; client: { name: string } } | null;
const whereOf = (p: Project) => (p ? `${p.client.name} · ${p.name || p.type}` : "Admin tasks");

// each client task's stage moves, oldest first: only for the tasks asked about
async function trails(ids: string[]) {
  const by = new Map<string, { action: string; at: Date }[]>();
  if (!ids.length) return by;
  const logs = await prisma.activityLog.findMany({
    where: { entity: "Task", entityId: { in: ids }, action: { contains: " → " } },
    select: { entityId: true, action: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  for (const l of logs) by.set(l.entityId, [...(by.get(l.entityId) ?? []), { action: l.action, at: l.createdAt }]);
  return by;
}

type TaskRow = { id: string; title: string; status: TaskStatus; workflow: string; createdAt: Date; updatedAt: Date; dueDate: Date | null; handedOffAt: Date | null; project: NonNullable<Project> };
type TodoRow = { id: string; title: string; status: keyof typeof WORK_TASK_STAGE; createdAt: Date; completedAt: Date | null; updatedAt: Date; dueDate: Date | null; project: Project };

// A client task's completion date is met once it first reaches the client,
// and a Notion import that arrived with the client already isn't scored
const taskLate = (t: { dueDate: Date | null; handedOffAt: Date | null; createdAt: Date }, end: Date) =>
  !!t.dueDate && !handoffUnknown(t.createdAt, t.handedOffAt) && finishedLate(t.dueDate, t.handedOffAt ?? end, t.createdAt);
const todoLate = (t: { dueDate: Date | null; completedAt: Date | null; updatedAt: Date; createdAt: Date }) => !!t.dueDate && finishedLate(t.dueDate, t.completedAt ?? t.updatedAt, t.createdAt);

// A client task is finished at `end`, when it was delivered (null while it's open)
const taskCard = (t: TaskRow, trail: { action: string; at: Date }[], end: Date | null): WorkCard => ({
  kind: "task",
  id: t.id,
  title: t.title,
  workflow: workflowOf(t.workflow),
  where: whereOf(t.project),
  client: t.project.client.name,
  stage: end ? null : { label: stageLabel(t.status, t.workflow), pill: STAGE[t.status].pill },
  start: startOf(trail, t.createdAt).toISOString(),
  end: end ? end.toISOString() : null,
  due: !end && t.dueDate && !t.handedOffAt ? dayOf(t.dueDate) : null,
  late: !!end && taskLate(t, end),
});

const todoCard = (t: TodoRow, done: boolean): WorkCard => ({
  kind: "work",
  id: t.id,
  title: t.title,
  workflow: "todo",
  where: whereOf(t.project),
  client: t.project?.client.name ?? null,
  stage: done ? null : { label: WORK_TASK_STAGE[t.status].label, pill: WORK_TASK_STAGE[t.status].pill },
  start: t.createdAt.toISOString(),
  end: done ? (t.completedAt ?? t.updatedAt).toISOString() : null,
  due: !done && t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
  late: done && todoLate(t),
});

// An editor's part (Abhishek, 21 Nov 2026): for a Member in Production, work
// is theirs up to Sent for approval (a revision too); from Sent for client
// approval on it's done, and counts as finished from that move
const EDITOR_DONE: TaskStatus[] = ["sent_for_client_approval", ...PART_DONE];
async function editorsOf(ids: string[]): Promise<Set<string>> {
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, departments: { select: { id: true, slug: true } } } });
  return new Set(users.filter(worksTheBoard).map((u) => u.id));
}

// What each of these people is on now, all of them in one pass: the live
// client work short of Final export ready (lib/workflow IN_PROGRESS) and
// open to-dos, read once and shared out to whoever holds each (its assignee
// and anyone brought onto it, each once), so the people list and a person's
// page can't disagree. Work set for a later day is theirs too (Abhishek, 19
// Nov 2026); an editor's stops at Sent for approval (EDITOR_DONE).
// Soonest due first.
export async function currentWorkOf(ids: string[]): Promise<Map<string, WorkCard[]>> {
  const holder = { OR: [{ assignedToId: { in: ids } }, { shares: { some: { userId: { in: ids } } } }] };
  const holders = { assignedToId: true, shares: { select: { userId: true } } } as const;
  const [tasks, open, editors] = await Promise.all([
    prisma.task.findMany({ where: { AND: [LIVE_TASK, holder, { status: { in: IN_PROGRESS } }] }, select: { ...TASK, ...holders } }),
    prisma.workTask.findMany({ where: { AND: [LIVE_WORK_TASK, holder] }, select: { ...TODO, ...holders } }),
    editorsOf(ids),
  ]);
  const trail = await trails(tasks.map((t) => t.id));
  const by = new Map(ids.map((id) => [id, [] as WorkCard[]]));
  const holdersOf = (t: { assignedToId: string | null; shares: { userId: string }[] }) => new Set([t.assignedToId, ...t.shares.map((s) => s.userId)]);
  for (const t of tasks) {
    const card = taskCard(t, trail.get(t.id) ?? [], null);
    for (const id of holdersOf(t)) if (id && !(editors.has(id) && EDITOR_DONE.includes(t.status))) by.get(id)?.push(card);
  }
  for (const t of open) {
    const card = todoCard(t, false);
    for (const id of holdersOf(t)) if (id) by.get(id)?.push(card);
  }
  for (const list of by.values()) list.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.start.localeCompare(b.start));
  return by;
}

// One person's, from the same pass
export async function currentWork(person: { id: string }): Promise<WorkCard[]> {
  return (await currentWorkOf([person.id])).get(person.id) ?? [];
}

// What counts as someone's finished work: their client work from Final
// export ready on (their part done; Abhishek, 19 Nov 2026), a paused or past
// client's too, since finished work is their record, and to-dos made here
// (not Notion's)
const doneTasks = (personId: string, editor: boolean) => ({ assignedToId: personId, status: { in: editor ? EDITOR_DONE : PART_DONE } });
const doneTodos = (personId: string) => ({ assignedToId: personId, status: "done" as const, fromNotion: false });

// How many they've finished in all, for the Completed tab before it's opened
export async function completedCount(personId: string) {
  const editor = (await editorsOf([personId])).has(personId);
  const [tasks, todos] = await Promise.all([prisma.task.count({ where: doneTasks(personId, editor) }), prisma.workTask.count({ where: doneTodos(personId) })]);
  return tasks + todos;
}

// A page of what they've finished, newest first, within a range of days if
// one is set, and how many the range holds. The list itself is ids and
// dates; only the page's tasks are read whole.
// Narrowing someone's finished work (Abhishek, 27 Nov 2026): words in its
// title, client or project; a client ("Admin tasks" for their own work); a
// kind of work; finished on time or late
export type DoneFilter = { q?: string; client?: string; kind?: Workflow; timing?: "on_time" | "late" };
export async function completedPage(personId: string, range: { from?: string; to?: string }, offset: number, limit: number, filter: DoneFilter = {}) {
  const editor = (await editorsOf([personId])).has(personId);
  const [tasks, todos] = await Promise.all([
    prisma.task.findMany({ where: doneTasks(personId, editor), select: { id: true, updatedAt: true, title: true, workflow: true, createdAt: true, dueDate: true, handedOffAt: true, project: PROJECT } }),
    prisma.workTask.findMany({ where: doneTodos(personId), select: { id: true, completedAt: true, updatedAt: true, title: true, createdAt: true, dueDate: true, project: PROJECT } }),
  ]);
  // finished when it was last moved to Final export ready (else Delivered),
  // not at its last edit (a Drive link added a week later); its last edit
  // only where no move was logged
  const delivered = await finishedAt(tasks.map((t) => t.id), editor);
  const all = [
    ...tasks.map((t) => {
      const at = delivered.get(t.id) ?? t.updatedAt;
      return { kind: "task" as const, id: t.id, at, title: t.title, client: t.project.client.name, project: projectLabel(t.project) ?? "", workflow: workflowOf(t.workflow), late: taskLate(t, at) };
    }),
    ...todos.map((t) => ({ kind: "work" as const, id: t.id, at: t.completedAt ?? t.updatedAt, title: t.title, client: t.project?.client.name ?? "Admin tasks", project: projectLabel(t.project) ?? "", workflow: "todo" as Workflow, late: todoLate(t) })),
  ];
  const words = (filter.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const { total, page } = pageOfDone(
    all.filter(
      (d) =>
        (!filter.client || d.client === filter.client) &&
        (!filter.kind || d.workflow === filter.kind) &&
        (!filter.timing || d.late === (filter.timing === "late")) &&
        words.every((w) => `${d.title} ${d.client} ${d.project}`.toLowerCase().includes(w))
    ),
    { ...range, offset, limit }
  );
  const end = new Map(page.map((p) => [p.id, p.at]));
  const taskIds = page.filter((p) => p.kind === "task").map((p) => p.id);
  const todoIds = page.filter((p) => p.kind === "work").map((p) => p.id);
  const [taskRows, todoRows, trail] = await Promise.all([
    taskIds.length ? prisma.task.findMany({ where: { id: { in: taskIds } }, select: TASK }) : [],
    todoIds.length ? prisma.workTask.findMany({ where: { id: { in: todoIds } }, select: TODO }) : [],
    trails(taskIds),
  ]);
  const cards = new Map([...taskRows.map((t) => [t.id, taskCard(t, trail.get(t.id) ?? [], end.get(t.id) ?? t.updatedAt)] as const), ...todoRows.map((t) => [t.id, todoCard(t, true)] as const)]);
  // what the filters offer: only the clients and kinds of work they've finished
  const clients = [...new Set(all.map((d) => d.client))].sort((a, b) => (a === "Admin tasks" ? 1 : b === "Admin tasks" ? -1 : a.localeCompare(b)));
  const kinds = (["video", "design", "todo"] as const).filter((k) => all.some((d) => d.workflow === k));
  return { total, cards: page.flatMap((p) => cards.get(p.id) ?? []), clients, kinds };
}

// A client task opened from its file on a project page (Abhishek, 21 Nov
// 2026: a click on a file shows its task's history, not its link): its card
// as Team work shows it, finished once delivered, and who has it
export async function fileTaskCard(id: string) {
  const t = await prisma.task.findUnique({ where: { id }, select: { ...TASK, assignedTo: { select: { role: true, email: true } } } });
  if (!t) return null;
  const done = t.status === "delivered_and_uploaded";
  const [trail, finished] = await Promise.all([trails([t.id]), done ? finishedAt([t.id], false) : null]);
  return { card: taskCard(t, trail.get(t.id) ?? [], done ? (finished?.get(t.id) ?? t.updatedAt) : null), assignee: t.assignedTo };
}

// One task, opened. Client work: each stage it went through, its delivered
// file and the notes worth reading. A to-do: who made it and when, its due
// date and each time that moved, its notes and links. No Drive link on a to-do.
export type Overview =
  | {
      kind: "task";
      workflow: string;
      due: string | null;
      drive: string | null;
      notes: string | null;
      reviewNotes: string | null;
      createdBy: string | null;
      phases: { stage: string; at: string; by: string | null; ms: number | null }[];
      // its file's draft and delivery dates, each time they moved (lib/stages dateChangeAction)
      dates: { kind: DateKind; from: string | null; to: string | null; by: string; at: string }[];
      // its due date, each time it moved and why (TaskDateChange)
      dueChanges: { from: string | null; to: string | null; reason: string; by: string; at: string }[];
    }
  | {
      kind: "work";
      due: string | null;
      createdBy: string | null;
      createdAt: string;
      notes: string | null;
      links: { label: string; url: string }[];
      dates: { from: string | null; to: string | null; reason: string; by: string; at: string }[];
    };

export async function overview(ref: { kind: "task" | "work"; id: string }, now = new Date()): Promise<Overview | null> {
  if (ref.kind === "task") {
    const [t, logs, dateLogs, record] = await Promise.all([
      prisma.task.findUnique({ where: { id: ref.id }, select: { status: true, workflow: true, createdAt: true, createdById: true, dueDate: true, driveLink: true, editingNotes: true, reviewNotes: true } }),
      prisma.activityLog.findMany({ where: { entity: "Task", entityId: ref.id, action: { contains: " → " } }, select: { action: true, createdAt: true, actor: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
      prisma.activityLog.findMany({ where: { entity: "Task", entityId: ref.id, action: { startsWith: "date:" } }, select: { action: true, createdAt: true, actor: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
      taskRecord({ kind: "task", id: ref.id }),
    ]);
    if (!t) return null;
    // who made it, for the first stage (Abhishek, 21 Nov 2026)
    const creator = t.createdById ? await prisma.user.findUnique({ where: { id: t.createdById }, select: { name: true } }) : null;
    const phases = stagePhases(
      logs.map((l) => ({ action: l.action, at: l.createdAt, by: l.actor.name })),
      t.createdAt,
      t.status,
      now
    );
    return {
      kind: "task",
      workflow: t.workflow,
      due: t.dueDate ? dayOf(t.dueDate) : null,
      drive: t.driveLink,
      notes: t.editingNotes,
      reviewNotes: t.reviewNotes,
      createdBy: creator?.name ?? null,
      phases: phases.map((p) => ({ ...p, at: p.at.toISOString() })),
      dates: dateLogs.flatMap((l) => {
        const d = parseDateChange(l.action);
        return d ? [{ ...d, by: l.actor.name, at: l.createdAt.toISOString() }] : [];
      }),
      dueChanges: record.dates.map(({ from, to, reason, by, at }) => ({ from, to, reason, by, at })),
    };
  }
  const [t, record] = await Promise.all([
    prisma.workTask.findUnique({ where: { id: ref.id }, select: { createdAt: true, dueDate: true, notes: true, links: true, createdBy: { select: { name: true } } } }),
    taskRecord({ kind: "work", id: ref.id }),
  ]);
  if (!t) return null;
  return {
    kind: "work",
    due: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
    createdBy: t.createdBy.name,
    createdAt: t.createdAt.toISOString(),
    notes: t.notes,
    links: ((t.links as { label?: string; url?: string }[] | null) ?? []).flatMap((l) => (l?.url ? [{ label: l.label || "Link", url: l.url }] : [])),
    dates: record.dates.map(({ from, to, reason, by, at }) => ({ from, to, reason, by, at })),
  };
}
