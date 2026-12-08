import { prisma } from "@/lib/prisma";
import { indiaDay } from "@/lib/due";
import { displayTeam, EMPLOYMENT_TYPE_LABEL } from "@/lib/teams";
import { IN_PROGRESS, LIVE_TASK, LIVE_WORK_TASK, PART_DONE, type TaskStatus } from "@/lib/workflow";
import { finishedAt } from "@/lib/delivered";
import { STAGE } from "@/lib/stages";
import { WORK_TASK_STAGE } from "@/lib/workTaskStages";
import { ENTRY_KINDS, periodFrom } from "@/lib/editorKpi";
import { collectedIn, isOverdue, ledger, payroll, upcoming } from "@/lib/finance";
import { clipText } from "@/lib/assistant";
import { leadEmails, podcastName } from "@/lib/space";
import { haystack, leadTerms, searchLeads } from "@/lib/leadSearch";
import type { Tool } from "@/lib/ai";
import { binRows, driveRows } from "./files";
import { loadPerformance, repeatedMistakes } from "../performance/data";
import { billingCycle, loadFinance, money } from "../finance/data";

// What the admin's assistant can read and propose, and nothing else: the
// dashboard's own tables, never settings, keys, passwords or client links.
//
// Every answer is plain text, one line per item, with a short ref (the first
// 8 characters of an id) rather than the id itself: a list of tasks as
// "title · client · person · stage" is a fraction of the tokens the same
// rows cost as JSON.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const d = (x: Date | null | undefined) => (x ? ((s) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`)(indiaDay(x)) : "");
const ref = (id: string) => id.slice(0, 8);
const today = () => indiaDay(new Date());
const MAX_ROWS = 30;
const more = (n: number) => (n > 0 ? `\n(${n} more; narrow the search to see them)` : "");

export const TOOLS: Tool[] = [
  {
    name: "search",
    description: "Find tasks, people, clients, projects, contracts or invoices whose name or title contains the words. Leads: records, table leads.",
    input_schema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
  },
  {
    name: "person",
    description: "One employee by name or ref: their record, what they're working on and this month's numbers.",
    input_schema: { type: "object", properties: { who: { type: "string" } }, required: ["who"] },
  },
  {
    name: "tasks",
    description:
      "List tasks (client editing work and everyone's own work). state: open (default), done or overdue. Dates are yyyy-mm-dd: completion dates for done, due dates otherwise.",
    input_schema: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["open", "done", "overdue"] },
        person: { type: "string" },
        client: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
      },
    },
  },
  {
    name: "performance",
    description: "Editors' grade (S, A+, A, B, C, D) for a month (yyyy-mm, default this one): the average of their videos' scores out of 100, and its parts: Quality (the inspection grade less mistakes), Efficiency (on time, few revisions) and Client acceptance (client changes and mistakes), with each video's grade. Leave out person for every editor.",
    input_schema: { type: "object", properties: { person: { type: "string" }, month: { type: "string" } } },
  },
  {
    name: "feedback",
    description: "The mistakes, feedback, praise and concerns logged about one editor in a month (yyyy-mm, default this one).",
    input_schema: {
      type: "object",
      properties: { person: { type: "string" }, month: { type: "string" }, kind: { type: "string", enum: Object.keys(ENTRY_KINDS) } },
      required: ["person"],
    },
  },
  {
    name: "client",
    description: "One client by name or ref: contact, billing, projects, open work and invoices.",
    input_schema: { type: "object", properties: { who: { type: "string" } }, required: ["who"] },
  },
  {
    name: "overview",
    description: "A summary: workload (open and overdue work per person), finance (money in and out, the team's pay), contracts, or clients.",
    input_schema: { type: "object", properties: { topic: { type: "string", enum: ["workload", "finance", "contracts", "clients"] } }, required: ["topic"] },
  },
  {
    name: "records",
    description: "Any other part of the dashboard, a table at a time, one line a row: leads (Sales and Leadwell; q finds a lead by anything it's known by: name, podcast, a person, email, handle, pasted link, country, board or stage; a typo too), boards, stages, properties, messages (Sales templates), files (project files), drive (Creative Exports: q a folder path like 'Client / 2026 / Project', a link or a name; what's in it), bin (Drive's bin, from Creative Exports), notices, documents, deliverables, onboarding, contracts, invoices, departments, roles, kinds (of work), client_tags, mistake_types, social, emails (tracked), inbox. q: words to look for.",
    input_schema: { type: "object", properties: { table: { type: "string" }, q: { type: "string" } }, required: ["table"] },
  },
  {
    name: "propose",
    description:
      "Propose a change. Nothing changes until the admin confirms it in the panel, so say what you proposed. action and changes: task_status {status}; task_due {due: yyyy-mm-dd}; task_assign {person}; employee {phone, email, position, department, salary, status: active|on_leave|former, joined, type: full_time|part_time|freelance|intern, notes}; feedback {kind: mistake|creative (a change for that video only, not counted)|positive|negative|guidance (a tip for the future, not scored), category (a mistake's type), body, day, points (required for positive or negative)}; invoice_status {status: draft|ready|sent|paid|overdue}; edit {kind: client|project|contract|department|role|board|portal|stage|tag|task|lead|file|property|message|deliverable|client_tag|document|step|mistake_type|kind|person, and what changes: name (title for a task, lead, document or step), color (stage or tag), status (client, project, contract), niche (client), stage or person (lead), project, drive_link or frameio_link (task); board or client whenever the admin names one}; file {do: link {link} (a project file's link; empty clears it)|approve {link?, grade?}|swap {with: the other file} (switch their links)|add {project, name, type, link?}|copy {file?, grade?} (ref a task: its Frame.io video to Drive, then delivered)|restore (from Drive's bin)|drive_move {to: folder}|drive_rename {name}|folder {in, name} (a new Drive folder); ref: the project file or task, or the Drive file or folder by its path from Creative Exports, link or name; project or client to narrow}; add {kind: todo {title, person, due}|notice {body}|lead {title, board}|department {name}|role {name, department}|stage {name, board, color}|client {name, niche}}. ref: the task's title or ref, the person's name, the invoice number, or the thing's current name (for add, the new one); no need to search first. Nothing can be deleted from here, and nothing in Drive is ever deleted or binned.",
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["task_status", "task_due", "task_assign", "employee", "feedback", "invoice_status", "edit", "add", "file"] },
        ref: { type: "string" },
        changes: { type: "object" },
      },
      required: ["action", "ref", "changes"],
    },
  },
];

// ---------- any table ----------

// Everything else in the dashboard, a table at a time (Abhishek, 21 Nov 2026:
// "all the access of the entire database"), one line a row. Never settings,
// keys, sign-ins, client invites or the AI meter.
type Has = { contains: string; mode: "insensitive" };
const line = (...parts: (string | number | null | undefined | false)[]) => parts.filter((x) => x !== null && x !== undefined && x !== false && x !== "").join(" · ");
const flat = (s: string, n: number) => clipText(s.replace(/\s+/g, " ").trim(), n);
const ROWS = { take: MAX_ROWS + 1 };
const words = (has?: Has): Has[] => (has?.contains ?? "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).map((w) => ({ contains: w, mode: "insensitive" }));
const TABLES: Record<string, (has?: Has) => Promise<string[]>> = {
  // the app's own lead search (lib/leadSearch, Abhishek 28 Nov 2026): by
  // anything a lead is known by, the board and stage it's on and who has it too
  leads: async (has) => {
    const rows = await prisma.lead.findMany({
      select: { id: true, title: true, values: true, vars: true, notes: true, board: { select: { name: true, fields: { select: { id: true, kind: true, options: { select: { id: true, name: true } } } } } }, stage: { select: { name: true } }, assignedTo: { select: { name: true } } },
      orderBy: { updatedAt: "desc" },
    });
    const lead = (l: (typeof rows)[number]) => ({ ...l, values: (l.values ?? {}) as Record<string, unknown>, vars: (l.vars ?? {}) as Record<string, unknown> });
    const hits = searchLeads(rows, (l) => haystack([...leadTerms(lead(l), l.board.fields), l.board.name, l.stage.name, l.assignedTo?.name]), has?.contains ?? "");
    return hits.slice(0, ROWS.take).map((l) => {
      const podcast = podcastName(lead(l));
      return line(ref(l.id), l.title, podcast && `podcast ${podcast}`, l.board.name, l.stage.name, l.assignedTo?.name ?? "no one", leadEmails(l.values).join(" "), l.notes && flat(l.notes, 120));
    });
  },
  boards: async (has) => (await prisma.space.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, kind: true, parent: { select: { name: true } }, team: { select: { name: true } }, _count: { select: { leads: true } } }, ...ROWS })).map((b) => line(ref(b.id), b.name, b.kind, b.parent?.name ?? b.team.name, b.kind === "board" && `${b._count.leads} leads`)),
  stages: async (has) => (await prisma.boardStage.findMany({ where: has ? { OR: [{ name: has }, { board: { name: has } }] } : {}, select: { id: true, name: true, board: { select: { name: true } }, _count: { select: { leads: true } } }, orderBy: { sortOrder: "asc" }, ...ROWS })).map((x) => line(ref(x.id), x.name, x.board.name, `${x._count.leads} leads`)),
  properties: async (has) => (await prisma.boardField.findMany({ where: has ? { OR: [{ name: has }, { board: { name: has } }] } : {}, select: { id: true, name: true, kind: true, required: true, board: { select: { name: true } } }, ...ROWS })).map((f) => line(ref(f.id), f.name, f.kind, f.board.name, f.required && "required")),
  messages: async (has) => (await prisma.stageMessage.findMany({ where: has ? { OR: [{ name: has }, { subject: has }, { stage: { board: { name: has } } }] } : {}, select: { id: true, name: true, channel: true, subject: true, stage: { select: { name: true, board: { select: { name: true } } } } }, ...ROWS })).map((m) => line(ref(m.id), m.name, m.channel, m.stage.board.name, m.stage.name, m.subject && `subject "${m.subject}"`)),
  // word by word, each in its name, project or client ("Elle Sera Reel 1 Hannah")
  files: async (has) => (await prisma.projectAsset.findMany({ where: { AND: words(has).map((w) => ({ OR: [{ name: w }, { project: { name: w } }, { project: { client: { name: w } } }] })) }, select: { id: true, name: true, contentType: true, link: true, dueDate: true, project: { select: { name: true, type: true, client: { select: { name: true } } } } }, ...ROWS })).map((a) => line(ref(a.id), a.name, a.contentType, a.project.client.name, a.project.name || a.project.type, a.dueDate && `due ${d(a.dueDate)}`, a.link ? "linked" : "no link yet")),
  notices: async (has) => (await prisma.notice.findMany({ where: has ? { body: has } : {}, select: { id: true, kind: true, body: true, createdAt: true, readAt: true }, orderBy: { createdAt: "desc" }, ...ROWS })).map((n) => line(ref(n.id), n.kind, flat(n.body, 140), d(n.createdAt), !n.readAt && "new")),
  documents: async (has) => (await prisma.clientDocument.findMany({ where: has ? { OR: [{ title: has }, { client: { name: has } }] } : {}, select: { id: true, title: true, content: true, client: { select: { name: true } } }, ...ROWS })).map((x) => line(ref(x.id), x.title, x.client.name, x.content && flat(x.content, 120))),
  deliverables: async (has) => (await prisma.deliverable.findMany({ where: has ? { OR: [{ name: has }, { client: { name: has } }] } : {}, select: { id: true, name: true, detail: true, client: { select: { name: true } } }, ...ROWS })).map((x) => line(ref(x.id), x.name, x.client.name, x.detail)),
  onboarding: async (has) => (await prisma.onboardingStep.findMany({ where: has ? { OR: [{ title: has }, { client: { name: has } }] } : {}, select: { id: true, title: true, done: true, client: { select: { name: true } } }, orderBy: { sortOrder: "asc" }, ...ROWS })).map((x) => line(ref(x.id), x.title, x.client.name, x.done ? "done" : "to do")),
  contracts: async (has) => (await prisma.contract.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, status: true, createdAt: true }, orderBy: { createdAt: "desc" }, ...ROWS })).map((x) => line(ref(x.id), x.name ?? "Untitled", x.status, d(x.createdAt))),
  invoices: async (has) => (await prisma.invoice.findMany({ where: has ? { OR: [{ number: has }, { client: { name: has } }] } : {}, select: { id: true, number: true, amount: true, currency: true, status: true, client: { select: { name: true } } }, orderBy: { createdAt: "desc" }, ...ROWS })).map((i) => line(ref(i.id), i.number, i.client.name, money(Number(i.amount), i.currency), i.status)),
  departments: async (has) => (await prisma.team.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, _count: { select: { members: true } } }, orderBy: { sortOrder: "asc" }, ...ROWS })).map((t) => line(ref(t.id), t.name, `${t._count.members} people`)),
  roles: async (has) => (await prisma.jobTitle.findMany({ where: has ? { OR: [{ name: has }, { team: { name: has } }] } : {}, select: { id: true, name: true, workflow: true, team: { select: { name: true } }, _count: { select: { holders: true } } }, ...ROWS })).map((r) => line(ref(r.id), r.name, r.team?.name, r.workflow, `${r._count.holders} people`)),
  kinds: async (has) => (await prisma.taskTag.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, workflow: true, team: { select: { name: true } } }, orderBy: { sortOrder: "asc" }, ...ROWS })).map((k) => line(ref(k.id), k.name, k.team?.name ?? "shared", k.workflow)),
  client_tags: async (has) => (await prisma.tag.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, color: true, _count: { select: { clients: true } } }, ...ROWS })).map((t) => line(ref(t.id), t.name, t.color, `${t._count.clients} clients`)),
  mistake_types: async (has) => (await prisma.feedbackCategory.findMany({ where: has ? { name: has } : {}, select: { id: true, name: true, points: true }, orderBy: { sortOrder: "asc" }, ...ROWS })).map((m) => line(ref(m.id), m.name, `${m.points} points`)),
  social: async (has) => (await prisma.socialAccount.findMany({ where: has ? { OR: [{ handle: has }, { client: { name: has } }] } : {}, select: { platform: true, handle: true, followers: true, client: { select: { name: true } } }, ...ROWS })).map((x) => line(x.client.name, x.platform, x.handle, x.followers !== null && `${x.followers} followers`)),
  emails: async (has) => (await prisma.trackedMail.findMany({ where: has ? { OR: [{ subject: has }, { to: has }] } : {}, select: { id: true, subject: true, to: true, sentAt: true, opens: true, clicks: true, repliedAt: true, bouncedAt: true }, orderBy: { sentAt: "desc" }, ...ROWS })).map((m) => line(ref(m.id), m.subject || "(no subject)", `to ${m.to}`, d(m.sentAt), `${m.opens} opens`, m.clicks > 0 && `${m.clicks} clicks`, m.repliedAt && "replied", m.bouncedAt && "bounced")),
  drive: (has) => driveRows(has?.contains),
  bin: (has) => binRows(has?.contains),
  inbox: async (has) => (await prisma.mailMessage.findMany({ where: has ? { OR: [{ subject: has }, { from: has }, { to: has }] } : {}, select: { subject: true, from: true, to: true, at: true, outgoing: true }, orderBy: { at: "desc" }, ...ROWS })).map((m) => line(m.outgoing ? "sent" : "received", d(m.at), `${m.from} to ${m.to}`, m.subject || "(no subject)")),
};
const RECORD_TABLES = Object.keys(TABLES);

async function records({ table, q }: { table: string; q?: string }) {
  const read = TABLES[table];
  if (!read) return `Tables: ${RECORD_TABLES.join(", ")}.`;
  const words = (q ?? "").trim();
  const rows = await read(words ? { contains: words, mode: "insensitive" } : undefined);
  return rows.length ? rows.slice(0, MAX_ROWS).join("\n") + more(rows.length - MAX_ROWS) : "Nothing matches.";
}

// ---------- lookups ----------

async function staff() {
  return prisma.user.findMany({ where: { employment: { not: "former" } }, include: { team: true, jobTitle: true }, orderBy: { name: "asc" } });
}

export async function findPerson(who: string) {
  const q = who.trim().toLowerCase();
  const all = await staff();
  const hit = all.filter((u) => u.id.startsWith(q) || u.name.toLowerCase() === q);
  const loose = hit.length ? hit : all.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().startsWith(q));
  return loose.length === 1 ? loose[0] : { none: loose.length === 0, options: loose.map((u) => u.name) };
}

// One open or finished task by its ref or the words in its title, from
// either kind (a client's editing task, or someone's own to-do)
export async function findTask(q: string) {
  const s = q.trim();
  const [tasks, work] = await Promise.all([
    prisma.task.findMany({ where: { OR: [{ id: { startsWith: s } }, { title: { contains: s, mode: "insensitive" } }] }, include: { assignedTo: true, revisedAs: { select: { id: true } } }, take: 5 }),
    prisma.workTask.findMany({ where: { OR: [{ id: { startsWith: s } }, { title: { contains: s, mode: "insensitive" } }] }, include: { assignedTo: true }, take: 5 }),
  ]);
  // a revision has its original's name (lib/clientChangesCheck): the original, revised and done, gives way to it
  const current = tasks.filter((t) => !t.revisedAs);
  const all = [...(current.length ? current : tasks).map((t) => ({ kind: "task" as const, t })), ...work.map((t) => ({ kind: "work" as const, t }))];
  if (all.length === 1) return all[0];
  const exact = all.filter((x) => x.t.id.startsWith(s));
  return exact.length === 1 ? exact[0] : { error: all.length ? `Which task? ${all.map((x) => x.t.title).join("; ")}` : "No task matches that." };
}

async function findClient(who: string) {
  const q = who.trim().toLowerCase();
  const all = await prisma.client.findMany({ orderBy: { name: "asc" } });
  const hit = all.filter((c) => c.id.startsWith(q) || c.name.toLowerCase() === q || c.slug === q);
  const loose = hit.length ? hit : all.filter((c) => c.name.toLowerCase().includes(q));
  return loose.length === 1 ? loose[0] : { none: loose.length === 0, options: loose.map((c) => c.name) };
}

const notFound = (what: string, r: { none: boolean; options: string[] }) =>
  r.none ? `No ${what} matches that.` : `Which ${what}? ${r.options.slice(0, 10).join(", ")}`;

const taskLine = (t: { id: string; title: string; status: TaskStatus; dueDate: Date | null; assignedTo: { name: string } | null; project: { name: string; type: string; client: { name: string } } }) =>
  `${ref(t.id)} · ${t.title} · ${t.project.client.name} · ${t.assignedTo?.name ?? "unassigned"} · ${STAGE[t.status].label}${t.dueDate ? ` · due ${d(t.dueDate)}` : ""}`;
const workLine = (t: { id: string; title: string; status: keyof typeof WORK_TASK_STAGE; dueDate: Date | null; completedAt?: Date | null; assignedTo: { name: string }; project: { client: { name: string } } | null }) =>
  `${ref(t.id)} · ${t.title} · ${t.project?.client.name ?? "own work"} · ${t.assignedTo.name} · ${WORK_TASK_STAGE[t.status].label}${t.dueDate ? ` · due ${d(t.dueDate)}` : ""}`;

const TASK_INCLUDE = { assignedTo: { select: { name: true } }, project: { select: { name: true, type: true, client: { select: { name: true } } } } } as const;

// ---------- the read tools ----------

async function search({ q }: { q: string }) {
  const words = q.trim();
  if (!words) return "Give some words to look for.";
  const has = { contains: words, mode: "insensitive" as const };
  const [tasks, work, people, clients, projects, contracts, invoices] = await Promise.all([
    prisma.task.findMany({ where: { title: has }, include: TASK_INCLUDE, orderBy: { updatedAt: "desc" }, take: 10 }),
    prisma.workTask.findMany({ where: { title: has }, include: { assignedTo: { select: { name: true } }, project: { select: { client: { select: { name: true } } } } }, orderBy: { updatedAt: "desc" }, take: 8 }),
    prisma.user.findMany({ where: { name: has, employment: { not: "former" } }, include: { jobTitle: true }, take: 5 }),
    prisma.client.findMany({ where: { name: has }, take: 5 }),
    prisma.project.findMany({ where: { OR: [{ name: has }, { type: has }] }, include: { client: true }, take: 6 }),
    prisma.contract.findMany({ where: { name: has }, select: { id: true, name: true, status: true }, take: 5 }),
    prisma.invoice.findMany({ where: { number: has }, include: { client: true }, take: 5 }),
  ]);
  const out = [
    ...tasks.map((t) => `task ${taskLine(t)}`),
    ...work.map((t) => `own task ${workLine(t)}`),
    ...people.map((p) => `person ${ref(p.id)} · ${p.name} · ${p.jobTitle?.name ?? ""}`),
    ...clients.map((c) => `client ${ref(c.id)} · ${c.name} · ${c.status}`),
    ...projects.map((p) => `project ${ref(p.id)} · ${p.name || p.type} · ${p.client.name} · ${p.status}`),
    ...contracts.map((c) => `contract ${ref(c.id)} · ${c.name ?? "Untitled"} · ${c.status}`),
    ...invoices.map((i) => `invoice ${ref(i.id)} · ${i.number} · ${i.client.name} · ${money(Number(i.amount), i.currency)} · ${i.status}`),
  ];
  return out.length ? out.join("\n") : "Nothing matches.";
}

async function editorLine(id: string, name: string, month: string) {
  const period = periodFrom({ view: "month", month }, today());
  const data = await loadPerformance({ from: period.from, editorId: id });
  if (!data.editors.length) return null;
  const sum = data.summary(period.from, period.to, id);
  const videos = data.videosIn(period.from, period.to, id);
  const cats = repeatedMistakes(data.feedback, period.from, period.to, id)
    .map((c) => `${c.category} ${c.count}${c.repeats ? ` (${c.repeats} repeated)` : ""}`)
    .join(", ");
  return [
    `${name}, ${month}${period.current ? " so far" : ""}: ${sum.letter.overall ?? "no grade"}${sum.overall !== null ? ` (${sum.overall})` : ""} over ${sum.videos} videos, ${sum.graded} graded · S ${sum.s}, A+ ${sum.aPlus}`,
    `Quality ${sum.letter.quality ?? "–"} (${sum.quality ?? "–"}) · Efficiency ${sum.letter.efficiency ?? "–"} (${sum.efficiency ?? "–"}) · Client acceptance ${sum.letter.client ?? "–"} (${sum.client ?? "–"})`,
    cats ? `Mistakes by type: ${cats}` : "",
    ...videos.slice(0, 12).map((v) => `- ${v.title}: ${v.score.letter.overall ?? "awaiting grade"}${v.score.overall !== null ? ` (${v.score.overall})` : ""}, graded ${v.score.quality.grade ?? "–"}, ${v.score.quality.mistakes} mistakes, ${v.score.efficiency.late} days late, ${v.score.efficiency.ours} revisions`),
  ]
    .filter(Boolean)
    .join("\n");
}

async function person({ who }: { who: string }) {
  const p = await findPerson(who);
  if (!("id" in p)) return notFound("person", p);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [open, work, recent] = await Promise.all([
    prisma.task.findMany({ where: { assignedToId: p.id, ...LIVE_TASK }, include: TASK_INCLUDE, orderBy: { dueDate: "asc" } }),
    prisma.workTask.findMany({ where: { assignedToId: p.id, ...LIVE_WORK_TASK }, include: { assignedTo: { select: { name: true } }, project: { select: { client: { select: { name: true } } } } } }),
    // their part done (lib/workflow PART_DONE); a move into it always updates the task
    prisma.task.findMany({ where: { assignedToId: p.id, status: { in: PART_DONE }, updatedAt: { gte: since } }, select: { id: true, updatedAt: true } }),
  ]);
  const finished = await finishedAt(recent.map((t) => t.id));
  const done30 = recent.filter((t) => (finished.get(t.id) ?? t.updatedAt) >= since).length;
  const record = [
    `${ref(p.id)} · ${p.name} · ${p.jobTitle?.name ?? "no position"} · ${displayTeam(p)?.name ?? "no department"} · access ${p.role} · ${p.employment}`,
    [
      p.email,
      p.phone,
      p.joinedAt && `joined ${indiaDay(p.joinedAt)} (${Math.floor((Date.now() - p.joinedAt.getTime()) / (30.44 * 86_400_000))} months ago)`,
      p.employmentType && EMPLOYMENT_TYPE_LABEL[p.employmentType],
      p.salary && `salary ₹${Number(p.salary).toLocaleString("en-IN")}/month`,
    ]
      .filter(Boolean)
      .join(" · "),
    p.notes ? `notes: ${clipText(p.notes, 200)}` : "",
  ];
  const now = [...open.map(taskLine), ...work.map(workLine)];
  const kpi = await editorLine(p.id, p.name, today().slice(0, 7));
  return [
    ...record.filter(Boolean),
    `Open now (${now.length}): ${now.length ? `\n${now.slice(0, 12).join("\n")}` : "nothing"}${more(now.length - 12)}`,
    `Client videos finished (Final export ready or delivered) in the last 30 days: ${done30}`,
    kpi ?? "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function tasks(input: { state?: string; person?: string; client?: string; from?: string; to?: string }) {
  const state = input.state ?? "open";
  let assignedToId: string | undefined;
  let clientId: string | undefined;
  if (input.person) {
    const p = await findPerson(input.person);
    if (!("id" in p)) return notFound("person", p);
    assignedToId = p.id;
  }
  if (input.client) {
    const c = await findClient(input.client);
    if (!("id" in c)) return notFound("client", c);
    clientId = c.id;
  }
  const day = (s: string | undefined, end = false) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T${end ? "23:59:59" : "00:00:00"}+05:30`) : undefined);
  const range = input.from || input.to ? { ...(day(input.from) ? { gte: day(input.from) } : {}), ...(day(input.to, true) ? { lte: day(input.to, true) } : {}) } : undefined;
  const who = assignedToId ? { assignedToId } : {};
  const inClient = clientId ? { project: { clientId } } : {};

  if (state === "done") {
    const [t, w] = await Promise.all([
      // their part done (lib/workflow PART_DONE); a move into it always updates the task, so the range's start holds
      prisma.task.findMany({ where: { ...who, ...inClient, status: { in: PART_DONE }, ...(range?.gte ? { updatedAt: { gte: range.gte } } : {}) }, include: TASK_INCLUDE, orderBy: { updatedAt: "desc" }, take: 120 }),
      clientId
        ? Promise.resolve([])
        : prisma.workTask.findMany({ where: { ...who, status: "done", ...(range ? { completedAt: range } : {}) }, include: { assignedTo: { select: { name: true } }, project: { select: { client: { select: { name: true } } } } }, orderBy: { completedAt: "desc" }, take: 60 }),
    ]);
    const finished = await finishedAt(t.map((x) => x.id));
    const inRange = (at: Date) => (!range?.gte || at >= range.gte) && (!range?.lte || at <= range.lte);
    const rows = [
      ...t.flatMap((x) => {
        const at = finished.get(x.id) ?? x.updatedAt;
        return inRange(at) ? [{ at, line: `${ref(x.id)} · ${x.title} · ${x.project.client.name} · ${x.assignedTo?.name ?? "unassigned"} · ${x.status === "delivered_and_uploaded" ? "delivered" : "final export ready"} ${d(at)}` }] : [];
      }),
      ...w.map((x) => ({ at: x.completedAt ?? x.updatedAt, line: `${ref(x.id)} · ${x.title} · ${x.project?.client.name ?? "own work"} · ${x.assignedTo.name} · done ${d(x.completedAt ?? x.updatedAt)}` })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    return rows.length ? `${rows.length} finished:\n${rows.slice(0, MAX_ROWS).map((r) => r.line).join("\n")}${more(rows.length - MAX_ROWS)}` : "Nothing finished matches.";
  }

  const overdue = state === "overdue" ? { dueDate: { lt: new Date(`${today()}T00:00:00+05:30`) } } : range ? { dueDate: range } : {};
  const [t, w] = await Promise.all([
    // LIVE_TASK's own project filter (current clients) takes the client too
    prisma.task.findMany({
      where: { ...who, ...LIVE_TASK, ...(clientId ? { project: { clientId, client: { status: "current" } } } : {}), ...overdue },
      include: TASK_INCLUDE,
      orderBy: { dueDate: "asc" },
    }),
    prisma.workTask.findMany({
      where: { ...who, ...LIVE_WORK_TASK, ...(clientId ? { projectId: { not: null }, project: { clientId } } : {}), ...overdue },
      include: { assignedTo: { select: { name: true } }, project: { select: { client: { select: { name: true } } } } },
      orderBy: { dueDate: "asc" },
    }),
  ]);
  const rows = [...t.map(taskLine), ...w.map(workLine)];
  return rows.length ? `${rows.length} ${state}:\n${rows.slice(0, MAX_ROWS).join("\n")}${more(rows.length - MAX_ROWS)}` : `Nothing ${state} matches.`;
}

async function performance({ person: who, month }: { person?: string; month?: string }) {
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : today().slice(0, 7);
  if (who) {
    const p = await findPerson(who);
    if (!("id" in p)) return notFound("person", p);
    return (await editorLine(p.id, p.name, m)) ?? `${p.name} isn't an editor, so has no editor numbers.`;
  }
  const period = periodFrom({ view: "month", month: m }, today());
  const data = await loadPerformance({ from: period.from });
  const team = data.summary(period.from, period.to);
  const lines = await Promise.all(data.editors.map((e) => editorLine(e.id, e.name, m)));
  return [`Team, ${m}: ${team.letter.overall ?? "no grade"}${team.overall !== null ? ` (${team.overall})` : ""} over ${team.videos} videos · S ${team.s}, A+ ${team.aPlus}`, ...lines.filter(Boolean)].join("\n");
}

async function feedback({ person: who, month, kind }: { person: string; month?: string; kind?: string }) {
  const p = await findPerson(who);
  if (!("id" in p)) return notFound("person", p);
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : today().slice(0, 7);
  const start = new Date(`${m}-01T00:00:00+05:30`);
  const end = new Date(new Date(start).setMonth(start.getMonth() + 1));
  const rows = await prisma.performanceEntry.findMany({
    where: { editorId: p.id, at: { gte: start, lt: end }, ...(kind ? { kind } : {}) },
    include: { task: { select: { title: true } } },
    orderBy: { at: "asc" },
  });
  if (!rows.length) return `Nothing logged about ${p.name} in ${m}.`;
  const lines = rows.map(
    (e) =>
      `${d(e.at)} · ${e.kind}${e.category ? `/${e.category}` : ""}${e.count > 1 ? ` ×${e.count}` : ""} · ${clipText(e.body.replace(/\s+/g, " "), 140)}${e.task ? ` · ${e.task.title}` : ""}${e.by ? ` · ${e.by}${e.fromClient ? " (client)" : ""}` : ""}${e.source === "manual" ? "" : ` · ${e.source}${e.reviewed ? "" : ", unreviewed"}`}`
  );
  return `${rows.length} entries for ${p.name}, ${m}:\n${lines.slice(0, 40).join("\n")}${more(lines.length - 40)}`;
}

async function client({ who }: { who: string }) {
  const c = await findClient(who);
  if (!("id" in c)) return notFound("client", c);
  const [projects, open, delivered, invoices] = await Promise.all([
    prisma.project.findMany({ where: { clientId: c.id, status: "in_progress" }, orderBy: { createdAt: "desc" }, take: 8 }),
    prisma.task.count({ where: { project: { clientId: c.id }, status: { in: IN_PROGRESS }, revisedAs: { is: null } } }),
    prisma.task.count({ where: { project: { clientId: c.id }, status: "delivered_and_uploaded", updatedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } }),
    prisma.invoice.findMany({ where: { clientId: c.id }, orderBy: { createdAt: "desc" }, take: 6 }),
  ]);
  const l = ledger(
    invoices.map((i) => ({ amount: Number(i.amount), status: i.status, dueDate: i.dueDate ? indiaDay(i.dueDate) : null, paidAt: i.paidAt ? indiaDay(i.paidAt) : null })),
    today()
  );
  return [
    `${ref(c.id)} · ${c.name} · ${c.status}${c.niche ? ` · ${c.niche}` : ""}`,
    [c.contact && `contact ${c.contact}`, c.email, c.whatsapp].filter(Boolean).join(" · "),
    `billing: ${billingCycle(c) ?? "not set"} · outstanding ${money(l.outstanding)}${l.overdue ? ` (${l.overdue} overdue)` : ""}`,
    `open tasks ${open} · delivered in the last 30 days ${delivered}`,
    projects.length ? `projects: ${projects.map((p) => `${p.name || p.type} (${p.status})`).join("; ")}` : "no active projects",
    invoices.length ? `invoices: ${invoices.map((i) => `${i.number ?? d(i.createdAt)} ${money(Number(i.amount), i.currency)} ${i.status}`).join("; ")}` : "",
    c.notes ? `notes: ${clipText(c.notes.replace(/\s+/g, " "), 240)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function overview({ topic }: { topic: string }) {
  const now = today();
  if (topic === "workload") {
    const [people, open, work] = await Promise.all([
      staff(),
      prisma.task.findMany({ where: LIVE_TASK, select: { assignedToId: true, dueDate: true } }),
      prisma.workTask.findMany({ where: LIVE_WORK_TASK, select: { assignedToId: true, dueDate: true } }),
    ]);
    const late = (x: { dueDate: Date | null }) => !!x.dueDate && indiaDay(x.dueDate) < now;
    const rows = people
      .map((p) => {
        const mine = [...open.filter((t) => t.assignedToId === p.id), ...work.filter((t) => t.assignedToId === p.id)];
        return { p, n: mine.length, late: mine.filter(late).length };
      })
      .filter((r) => r.n)
      .sort((a, b) => b.n - a.n);
    const unassigned = open.filter((t) => !t.assignedToId).length;
    return `Open work by person (overdue in brackets):\n${rows.map((r) => `${r.p.name}: ${r.n}${r.late ? ` (${r.late} overdue)` : ""}`).join("\n") || "no one has open work"}${unassigned ? `\nUnassigned client tasks: ${unassigned}` : ""}`;
  }
  if (topic === "finance") {
    const f = await loadFinance();
    const inr = f.invoices.filter((i) => i.currency === "INR");
    const l = ledger(inr, f.today);
    const soon = upcoming(inr, f.today);
    const paid = f.team.filter((t) => t.salary !== null || t.now.paid > 0);
    const pay = payroll(paid.map((t) => t.now));
    const unpaid = f.invoices.filter((i) => ["ready", "sent", "overdue"].includes(i.status));
    return [
      `Clients (paid through Skydo, not connected yet): collected this month ${money(collectedIn(inr, f.month))} · outstanding ${money(l.outstanding)} (${l.unpaid} unpaid, ${l.overdue} overdue) · due in the next 30 days ${money(soon.amount)}`,
      unpaid.length ? `Unpaid invoices:\n${unpaid.map((i) => `${ref(i.id)} · ${i.client.name} · ${money(i.amount, i.currency)} · ${i.status}${i.dueDate ? ` · due ${i.dueDate}` : ""}${isOverdue(i, f.today) ? " · OVERDUE" : ""}`).join("\n")}` : "No unpaid invoices.",
      `Team pay ${f.month} (from the payroll sheet${f.sheet ? "" : ", not linked yet"}): due ${money(pay.obligations)} · recorded paid ${money(pay.paid)} · pending ${money(pay.pending)}`,
      paid.map((t) => `${t.p.name}: salary ${t.salary === null ? "not set" : money(t.salary)}, paid ${money(t.now.paid)}`).join("\n"),
    ].join("\n");
  }
  if (topic === "contracts") {
    const rows = await prisma.contract.findMany({ orderBy: { updatedAt: "desc" }, select: { id: true, name: true, status: true, details: true, updatedAt: true }, take: 40 });
    if (!rows.length) return "No contracts yet.";
    return rows
      .map((c) => {
        const x = (c.details ?? {}) as { entity?: string; termMonths?: number | null; monthlyFee?: number | null; currency?: string; country?: string };
        return `${ref(c.id)} · ${x.entity || c.name || "Untitled"} · ${c.status}${x.monthlyFee ? ` · ${x.currency ?? ""} ${x.monthlyFee}/month` : ""}${x.termMonths ? ` · ${x.termMonths} months` : ""}${x.country ? ` · ${x.country}` : ""} · updated ${d(c.updatedAt)}`;
      })
      .join("\n");
  }
  if (topic === "clients") {
    const rows = await prisma.client.findMany({
      where: { status: { not: "previous" } },
      include: { _count: { select: { projects: { where: { status: "in_progress" } } } } },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    });
    const open = await prisma.task.groupBy({ by: ["projectId"], where: { ...LIVE_TASK, status: { in: IN_PROGRESS } }, _count: true });
    const projectClient = new Map((await prisma.project.findMany({ where: { id: { in: open.map((o) => o.projectId) } }, select: { id: true, clientId: true } })).map((p) => [p.id, p.clientId]));
    const openBy = new Map<string, number>();
    for (const o of open) openBy.set(projectClient.get(o.projectId)!, (openBy.get(projectClient.get(o.projectId)!) ?? 0) + o._count);
    return rows.map((c) => `${ref(c.id)} · ${c.name} · ${c.status} · ${c._count.projects} active projects · ${openBy.get(c.id) ?? 0} open tasks · billing ${billingCycle(c) ?? "not set"}`).join("\n");
  }
  return "Topics: workload, finance, contracts, clients.";
}

const READERS: Record<string, (input: never) => Promise<string>> = {
  search: search as never,
  person: person as never,
  tasks: tasks as never,
  performance: performance as never,
  feedback: feedback as never,
  client: client as never,
  overview: overview as never,
  records: records as never,
};

// one tool call, its answer clipped so a big list can't run up the bill
export async function runTool(name: string, input: Record<string, unknown>): Promise<string> {
  const reader = READERS[name];
  if (!reader) return `No tool called ${name}.`;
  try {
    return clipText(await reader(input as never), 3500);
  } catch (err) {
    return `That didn't work: ${err instanceof Error ? err.message : "unknown error"}`;
  }
}

export { person as personSummary, client as clientSummary, overview as overviewOf, performance as performanceOf, feedback as feedbackOf };
