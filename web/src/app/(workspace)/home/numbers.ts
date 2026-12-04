import { prisma } from "@/lib/prisma";
import { addDays, mondayOf } from "@/lib/editorKpi";
import { graceCutoff } from "@/lib/overdue";
import { assigneeWhere, DEPT, isFounder, isLead, visibleClientWhere, type Viewer } from "@/lib/scope";
import { IN_PROGRESS, LIVE_TASK } from "@/lib/workflow";
import { logoSrcAt } from "@/lib/photos";
import { logoVersions } from "@/lib/pictureVersions";
import { dayOf as dayStage, isReplied } from "@/lib/space";
import { uploadedTo } from "../org/space/data";

// The numbers across the top of Home (Ashmit, 2 Dec 2026): the few that say
// whether the business is moving, each opening the page behind it. Never
// money: Home is seen beyond Level 1's eyes.
//
//   Level 1 (and the developer)  every active client as a card, delivery,
//                                and sales this week, lead to client
//   Level 2                      their clients and delivery, over their
//                                departments
//   Level 3                      none

export type HomeNumber = {
  key: string;
  label: string;
  value: number | string;
  // a line under it: "+2 this month"
  note?: string;
  href: string;
  // red when it needs fixing
  alarm?: boolean;
};
export type HomeNumberGroup = { title: string; funnel?: boolean; items: HomeNumber[] };
// an active client as its card on Home: what's open for them, and what's late
export type HomeClient = { id: string; slug: string; name: string; niche: string | null; logo: string | null; open: number; late: number };
export type HomeTop = { groups: HomeNumberGroup[]; clients: HomeClient[]; newClients: number };

// midnight in India on a yyyy-mm-dd day
const midnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

export async function homeNumbers(viewer: Viewer, today: string): Promise<HomeTop> {
  const full = isFounder(viewer);
  if (!full && !isLead(viewer)) return { groups: [], clients: [], newClients: 0 };
  const scope = assigneeWhere(viewer);
  const clients = { status: "current", ...visibleClientWhere(viewer) };
  const dayStart = midnight(today);
  // a task in its 3 PM grace isn't late yet (lib/overdue)
  const grace = graceCutoff(new Date());
  const weekStart = midnight(mondayOf(today));
  const monthStart = midnight(`${today.slice(0, 7)}-01`);

  const [active, logos, open, newClients, deliveredLogs, approval, sales] = await Promise.all([
    prisma.client.findMany({ where: clients, select: { id: true, slug: true, name: true, niche: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    logoVersions(),
    // the work in hand for each, as the Clients page counts it (IN_PROGRESS)
    prisma.task.findMany({ where: { AND: [LIVE_TASK, scope, { status: { in: IN_PROGRESS } }] }, select: { dueDate: true, handedOffAt: true, createdAt: true, project: { select: { clientId: true } } } }),
    // new this month: beside Active clients (Level 1's is also at the end of Sales)
    prisma.client.count({ where: { ...clients, createdAt: { gte: monthStart } } }),
    // what reached Delivered this week, from the stage changes (lib/stages)
    prisma.activityLog.findMany({
      where: { entity: "Task", action: { contains: "→ delivered_and_uploaded" }, createdAt: { gte: weekStart } },
      select: { entityId: true },
    }),
    prisma.task.count({ where: { AND: [LIVE_TASK, scope, { status: "sent_for_client_approval" }] } }),
    full ? salesNumbers(today, weekStart, monthStart) : null,
  ]);
  const delivered = deliveredLogs.length
    ? await prisma.task.count({ where: { AND: [scope, { id: { in: [...new Set(deliveredLogs.map((l) => l.entityId))] }, status: "delivered_and_uploaded" }] } })
    : 0;
  const count = (id: string, late: boolean) =>
    open.filter((t) => t.project.clientId === id && (!late || (!!t.dueDate && t.dueDate < dayStart && !t.handedOffAt && t.createdAt < grace))).length;

  const groups: HomeNumberGroup[] = [
    {
      title: "Delivery",
      items: [
        { key: "delivered", label: "Delivered this week", value: delivered, href: "/board" },
        // filled in by Home from its own list, so it matches Overdue there (home/page)
        { key: "late", label: "Late tasks", value: 0, href: "/home" },
        { key: "approval", label: "With client for approval", value: approval, href: "/board" },
      ],
    },
  ];
  if (sales) groups.push({ title: "Sales this week", funnel: true, items: sales });
  return {
    groups,
    clients: active.map((c) => ({ ...c, logo: logoSrcAt(c.slug, logos.get(c.id)), open: count(c.id, false), late: count(c.id, true) })),
    newClients,
  };
}

// Sales this week, lead to client: leads added, reached out to for the
// first time, replies, calls booked, and the clients won this month. From
// the moves on the outreach boards (LeadEvent), as Sales' own home counts.
async function salesNumbers(today: string, weekStart: Date, monthStart: Date): Promise<HomeNumber[]> {
  const team = await prisma.team.findUnique({ where: { slug: DEPT.sales }, select: { id: true } });
  const href = "/org/sales";
  const monthAgo = midnight(addDays(today, -29));
  const outreach = team ? { board: { teamId: team.id, parent: { leadBank: false } } } : null;
  const [added, stages, moves, won] = await Promise.all([
    team ? prisma.lead.count({ where: { AND: [uploadedTo(team.id), { createdAt: { gte: weekStart } }] } }) : 0,
    team ? prisma.boardStage.findMany({ where: { board: { teamId: team.id } }, select: { name: true, role: true } }) : [],
    // the month's moves, for the week's numbers and the month's reply rate
    outreach
      ? prisma.leadEvent.findMany({ where: { kind: "moved", createdAt: { gte: monthAgo }, lead: outreach }, select: { leadId: true, fromStage: true, toStage: true, createdAt: true } })
      : [],
    prisma.client.count({ where: { createdAt: { gte: monthStart } } }),
  ]);
  const replied = new Set(stages.filter((s) => isReplied(s)).map((s) => s.name));
  // a first reach out: onto a day of the sequence from outside it
  const firstReach = (m: (typeof moves)[number]) => dayStage(m.toStage ?? "") != null && (m.fromStage == null || dayStage(m.fromStage) == null);
  const leads = (list: typeof moves) => new Set(list.map((m) => m.leadId));
  const week = moves.filter((m) => m.createdAt >= weekStart);
  const reached = leads(week.filter(firstReach)).size;
  const replies = leads(week.filter((m) => replied.has(m.toStage ?? ""))).size;
  const calls = leads(week.filter((m) => /^call booked\b/i.test(m.toStage ?? ""))).size;
  // of the leads first reached in the last 30 days, how many have replied
  const reachedMonth = leads(moves.filter((m) => m.createdAt >= monthAgo && firstReach(m)));
  const repliedMonth = [...leads(moves.filter((m) => replied.has(m.toStage ?? "")))].filter((id) => reachedMonth.has(id)).length;
  const rate = reachedMonth.size ? `${Math.round((repliedMonth / reachedMonth.size) * 100)}% reply rate (30 days)` : undefined;
  return [
    { key: "added", label: "Leads added", value: added, href },
    { key: "reached", label: "Reached out", value: reached, href },
    { key: "replies", label: "Replies", value: replies, note: rate, href },
    { key: "calls", label: "Calls booked", value: calls, href },
    { key: "won", label: "New clients this month", value: won, href: "/clients" },
  ];
}
