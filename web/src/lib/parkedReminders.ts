import { prisma } from "./prisma";
import { dayOf } from "./editorKpi";
import { AFTER, dueReminders } from "./space.ts";

// Parked for later (Abhishek, 20 Nov 2026): a lead the team is to reach out
// to again. A hard rule since 28 Nov 2026: from its day (picked in its
// window; with none, the day after it was parked), whoever has the lead
// (else whoever added it) is reminded every day until it leaves Parked for
// later. One notice per lead: still there, it comes back to the top as new;
// cleared, a new one comes the next day. Off Parked, or put off to a later
// day, its notice goes. Run each night with the rest (api/cron/analytics).

const PARKED = { OR: [{ role: "parked" }, { role: null, name: { startsWith: "parked", mode: "insensitive" as const } }] };

export async function sweepParked(now = new Date()): Promise<number> {
  const leads = await prisma.lead.findMany({
    where: { stage: PARKED },
    select: { id: true, title: true, vars: true, stageSince: true, assignedToId: true, createdById: true, stage: { select: { name: true, role: true } }, board: { select: { name: true } } },
  });
  const due = dueReminders(
    leads.map((l) => ({ ...l, since: dayOf(l.stageSince) })),
    dayOf(now),
  );
  const dueIds = new Set(due.map((l) => l.id));

  // a reminder no longer due (moved on, dead, or put off to a later day): its notice goes
  const held = await prisma.$queryRaw<{ id: string; notice: string }[]>`SELECT id, vars->>${AFTER.notice} AS notice FROM "Lead" WHERE vars->>${AFTER.notice} IS NOT NULL`;
  for (const h of held.filter((x) => !dueIds.has(x.id))) {
    await prisma.$transaction([
      prisma.notice.deleteMany({ where: { id: h.notice } }),
      prisma.$executeRaw`UPDATE "Lead" SET "vars" = "vars" - ${AFTER.notice}::text WHERE id = ${h.id}`,
    ]);
  }

  for (const l of due) {
    const forId = l.assignedToId ?? l.createdById;
    const body = `Reach out to ${l.title} again today. It was parked for later on ${l.board.name}.`;
    const id = (l.vars as Record<string, unknown> | null)?.[AFTER.notice];
    // still there: back to the top, unread, for whoever has the lead now
    const { count } = typeof id === "string" ? await prisma.notice.updateMany({ where: { id }, data: { forId, body, createdAt: now, readAt: null } }) : { count: 0 };
    if (count) continue;
    const notice = await prisma.notice.create({ data: { forId, kind: "note", body, createdAt: now }, select: { id: true } });
    await prisma.$executeRaw`UPDATE "Lead" SET "vars" = jsonb_set(coalesce("vars", '{}'::jsonb), ARRAY[${AFTER.notice}::text], ${JSON.stringify(notice.id)}::jsonb, true) WHERE id = ${l.id}`;
  }
  return due.length;
}
