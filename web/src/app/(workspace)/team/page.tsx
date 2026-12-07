import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { PUBLIC_CLIENT_SELECT } from "@/lib/publicUser";
import { getSessionUserId } from "@/lib/auth";
import { photoSrcAt } from "@/lib/photos";
import { photoVersions } from "@/lib/pictureVersions";
import { canEditPeople, canSetAccess, isFounder, peopleWhere } from "@/lib/scope";
import { getViewer } from "@/lib/viewer";
import { PeopleDirectory, type PersonRecord, type TaskEntry } from "./PeopleDirectory";
import { totals, type HistoryItem } from "@/lib/history";
import { indiaDay } from "@/lib/due";
import { LIVE_TASK, LIVE_WORK_TASK, PART_DONE } from "@/lib/workflow";
import { finishedAt } from "@/lib/delivered";
import { STAGE } from "@/lib/stages";
import { WORK_TASK_STAGE } from "@/lib/workTaskStages";
import { displayTeam } from "@/lib/teams";
import { periodFrom } from "@/lib/editorKpi";
import { loadPerformance } from "../performance/data";
import { summaryFacts } from "../performance/shared";
import { projectLabel } from "@/lib/projectOrder";

export const dynamic = "force-dynamic";

// Everyone at the agency: their record, what they're on now and how the
// last month went. Admin (and Abhishek) see and edit
// everyone; a core member sees their own team read-only, which is enough to
// know who's on what without handing them salaries.
// ?person=<id> opens straight on that person (linked from Finance)
export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  const { person } = await searchParams;
  const sessionUserId = await getSessionUserId();
  if (!sessionUserId) redirect("/login");

  const me = await getViewer();
  if (!me) redirect("/login");

  const viewer = me;
  const canEdit = canEditPeople(viewer);
  // the directory, and who sits in which department, is Level 1's alone
  if (!isFounder(me)) redirect("/home");

  // a Lead sees the people in their departments, never a Founder
  const where = peopleWhere(viewer);

  // editors are read by their videos' grades (Performance), this week:
  // asked for now, alongside everything else, and read further down
  const today = indiaDay(new Date());
  const week = periodFrom({}, today);
  const kpi = loadPerformance({ from: week.from });
  // if it fails, it fails where it's read below, not as a stray rejection meanwhile
  kpi.catch(() => {});

  const [people, teams, jobTitles, workTags, photos] = await Promise.all([
    prisma.user.findMany({
      where,
      // not the stored photo (it's addressed by its version) nor the password hash
      omit: { avatarUrl: true, passwordHash: true },
      include: { team: true, jobTitle: true, departments: { select: { id: true } }, roles: { select: { id: true, name: true }, orderBy: { sortOrder: "asc" } } },
      orderBy: [{ employment: "asc" }, { name: "asc" }],
    }),
    prisma.team.findMany({ orderBy: { sortOrder: "asc" }, include: { _count: { select: { access: { where: { employment: { not: "former" } } } } } } }),
    prisma.jobTitle.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    canEdit
      ? prisma.taskTag.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], include: { _count: { select: { tasks: true, workTasks: true } } } })
      : [],
    photoVersions(),
  ]);

  // What the roster is carrying now and what it finished in the last 30
  // days, in four queries for the whole agency and grouped in memory. The
  // full record of finished work is History's job, not this page's.
  const ids = people.map((p) => p.id);
  // eslint-disable-next-line react-hooks/purity -- a server render: "now" is the moment of this request
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [openWorkRows, openClientRows, finishedWork, deliveredClient] = await Promise.all([
    prisma.workTask.findMany({
      where: { assignedToId: { in: ids }, ...LIVE_WORK_TASK },
      include: { tags: true, project: { include: { client: { select: PUBLIC_CLIENT_SELECT } } } },
      orderBy: [{ dueDate: "asc" }, { sortOrder: "asc" }],
    }),
    prisma.task.findMany({
      where: { assignedToId: { in: ids }, ...LIVE_TASK },
      include: { project: { include: { client: { select: PUBLIC_CLIENT_SELECT } } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.workTask.findMany({
      where: { assignedToId: { in: ids }, status: "done", OR: [{ completedAt: { gte: since } }, { completedAt: null, updatedAt: { gte: since } }] },
      select: { assignedToId: true, createdAt: true, completedAt: true, updatedAt: true, dueDate: true },
    }),
    prisma.task.findMany({
      // a move into it always updates the task, so nothing finished since is older than this
      where: { assignedToId: { in: ids }, status: { in: PART_DONE }, updatedAt: { gte: since } },
      select: { id: true, assignedToId: true, createdAt: true, updatedAt: true, dueDate: true, handedOffAt: true, revisionCount: true },
    }),
  ]);

  const dueOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

  const kpiData = await kpi;
  const editorKpiFor = (id: string) => {
    if (!kpiData.editors.some((e) => e.id === id)) return null;
    const sum = kpiData.summary(week.from, week.to, id);
    const f = summaryFacts(sum);
    return {
      letter: sum.letter.overall,
      score: canEdit ? sum.overall : null,
      videos: sum.videos,
      parts: (["quality", "efficiency", "client"] as const).map((part) => ({ part, letter: sum.letter[part], score: canEdit ? sum[part] : null, fact: f[part] || undefined })),
    };
  };

  // What's in flight right now — the first question this page answers.
  const currentFor = (id: string): TaskEntry[] => [
    ...openClientRows
      .filter((t) => t.assignedToId === id)
      .map((t) => ({
        id: t.id,
        title: t.title,
        kind: "client" as const,
        status: STAGE[t.status].label,
        pill: STAGE[t.status].pill,
        client: t.project.client.name,
        project: projectLabel(t.project),
        tags: [] as string[],
        due: dueOf(t.dueDate),
      })),
    ...openWorkRows
      .filter((t) => t.assignedToId === id)
      .map((t) => ({
        id: t.id,
        title: t.title,
        kind: "work" as const,
        status: WORK_TASK_STAGE[t.status].label,
        pill: WORK_TASK_STAGE[t.status].pill,
        client: t.project?.client.name ?? null,
        project: projectLabel(t.project),
        tags: t.tags.map((x) => x.name),
        due: dueOf(t.dueDate),
      })),
  ];

  // finished when their part was done (lib/workflow PART_DONE), within the 30 days
  const finished = await finishedAt(deliveredClient.map((t) => t.id));
  const doneClient = deliveredClient.map((t) => ({ ...t, at: finished.get(t.id) ?? t.updatedAt })).filter((t) => t.at >= since);
  // the last 30 days, scored the way History scores them (lib/history.ts)
  const performanceFor = (id: string) => {
    const base = { id, kind: "client" as const, title: "", personId: id, person: "", team: null, client: null, project: null, tags: [], startedAt: null };
    const items: HistoryItem[] = [
      ...doneClient
        .filter((t) => t.assignedToId === id)
        .map((t) => ({ ...base, createdAt: t.createdAt, completedAt: t.at, dueDate: t.dueDate, handedOffAt: t.handedOffAt, revisions: t.revisionCount })),
      ...finishedWork
        .filter((t) => t.assignedToId === id)
        .map((t) => ({ ...base, kind: "internal" as const, createdAt: t.createdAt, completedAt: t.completedAt ?? t.updatedAt, dueDate: t.dueDate, handedOffAt: null, revisions: 0 })),
    ];
    const { completed, onTimePct, medianTurnaround, revisionsPerTask } = totals(items);
    return { completed, onTimePct, medianTurnaround, revisionsPerTask };
  };

  const records: PersonRecord[] = people.map((p) => ({
    id: p.id,
    name: p.name,
    email: p.email,
    phone: p.phone,
    avatarUrl: photoSrcAt(p.id, photos.get(p.id)),
    role: p.role,
    employment: p.employment,
    employmentType: p.employmentType,
    teamId: p.teamId,
    // shown under Editors / Operations / … as the rest of the app shows them
    teamName: displayTeam(p)?.name ?? null,
    // the department itself: Operations for an editor, none for an admin
    // who spans the company
    departmentName: p.team?.name ?? null,
    shownTeam: displayTeam(p)?.slug ?? null,
    jobTitleId: p.jobTitleId,
    // what they do: their roles (positions are gone)
    jobTitleName: p.roles.map((r) => r.name).join(", ") || null,
    position: p.position,
    joinedAt: dueOf(p.joinedAt),
    birthday: dueOf(p.birthday),
    emergencyContact: p.emergencyContact,
    // Decimal doesn't survive the trip to a client component, and this is
    // the one page allowed to show it at all — so it crosses as a string,
    // and only when the viewer may edit people.
    salary: canEdit && p.salary ? p.salary.toString() : null,
    notes: p.notes,
    current: currentFor(p.id),
    overdue: currentFor(p.id).filter((t) => t.due && t.due < today).length,
    performance: performanceFor(p.id),
    editorKpi: editorKpiFor(p.id),
    departmentIds: p.departments.map((d) => d.id),
    roleIds: p.roles.map((r) => r.id),
    canSetAccess: canSetAccess(viewer, { ...p, departmentIds: p.departments.map((d) => d.id) }),
  }));

  return (
    <div className="h-full">
      <PeopleDirectory
        people={records}
        teams={teams.map((t) => ({ id: t.id, name: t.name, slug: t.slug, people: t._count.access, keywords: t.keywords }))}
        jobTitles={jobTitles.map((j) => ({ id: j.id, name: j.name, teamId: j.teamId, workflow: j.workflow, people: people.filter((p) => p.employment !== "former" && p.roles.some((r) => r.id === j.id)).length }))}
        workTags={workTags.map((t) => ({ id: t.id, name: t.name, teamId: t.teamId, uses: t._count.tasks + t._count.workTasks, roleId: t.roleId, workflow: t.workflow }))}
        canEdit={canEdit}
        seesLevels={isFounder(viewer)}
        editableTeamIds={isFounder(viewer) ? teams.map((t) => t.id) : viewer.departments.map((d) => d.id)}
        meId={me.id}
        openFirst={person}
      />
    </div>
  );
}
