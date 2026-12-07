import { prisma } from "./prisma";
import { parseStageChange } from "./stages";
import { workflowOf } from "./workflow";

// When each first reached one of these stages: for My tasks' Completed list,
// when it left its person's hands (lib/workflow OWN_DONE; Abhishek, 4 Dec
// 2026: sent to the client on 3 Dec is done on 3 Dec, whatever moved it later).
// A tick in its 3 PM grace was already logged at the day before (lib/taskTrack).
export async function firstInto(taskIds: string[], stages: string[]): Promise<Map<string, Date>> {
  const first = new Map<string, Date>();
  if (!taskIds.length) return first;
  const logs = await prisma.activityLog.findMany({
    where: { entity: "Task", entityId: { in: taskIds } },
    select: { entityId: true, action: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  for (const l of logs) {
    const to = parseStageChange(l.action)?.to;
    if (to && stages.includes(to) && !first.has(l.entityId)) first.set(l.entityId, l.createdAt);
  }
  return first;
}

// When each task was last marked delivered, from the activity log: not its
// updatedAt, which moves with any later edit (a Notion sync). No entry
// means no move was ever recorded here (it arrived from Notion already
// delivered); each caller decides what that means for it.
export async function deliveredAt(taskIds: string[]): Promise<Map<string, Date>> {
  return (await lastMoves(taskIds)).get("delivered_and_uploaded") ?? new Map();
}

// When the editor's part was done (Team work, Abhishek, 19 Nov 2026): its
// last move into Final export ready, else into Delivered. For a Production
// Member (`toClient`, 21 Nov 2026), its last move into Sent for client
// approval comes first: their part ends when it goes to the client.
export async function finishedAt(taskIds: string[], toClient = false): Promise<Map<string, Date>> {
  const moves = await lastMoves(taskIds);
  return new Map([
    ...(moves.get("delivered_and_uploaded") ?? []),
    ...(moves.get("final_export_ready") ?? []),
    ...(toClient ? (moves.get("sent_for_client_approval") ?? []) : []),
  ]);
}

// each task's last move into each stage, by stage
async function lastMoves(taskIds: string[]): Promise<Map<string, Map<string, Date>>> {
  const by = new Map<string, Map<string, Date>>();
  if (!taskIds.length) return by;
  const logs = await prisma.activityLog.findMany({
    where: { entity: "Task", entityId: { in: taskIds } },
    select: { entityId: true, action: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  for (const l of logs) {
    const to = parseStageChange(l.action)?.to;
    if (to) by.set(to, (by.get(to) ?? new Map()).set(l.entityId, l.createdAt));
  }
  return by;
}

// A file delivered and uploaded: its task marked so; with no task, approved
// (it has the day it was). A link on it, even a Drive one, is only there for
// the client to look at until then (Abhishek, 7 Dec 2026: a Drive link put
// in for the client to check showed as delivered).
export const fileIn = (a: { deliveredAt: Date | null; task: { status: string } | null }) =>
  a.task ? a.task.status === "delivered_and_uploaded" : !!a.deliveredAt;
export const finalLink = (link: string | null) => !!link && !/^https?:\/\/(?:[^/]*\.)?(?:f\.io|frame\.io)(?:[/?#]|$)/i.test(link);

// The final link a task already has: its Drive link. A design handed in
// before 1 Dec 2026 kept its one link as its review link, which counts too
// unless it's Frame.io's.
export function taskFinalLink(t: { workflow?: string | null; driveLink: string | null; frameioLink: string | null } | null | undefined): string | null {
  if (!t) return null;
  if (finalLink(t.driveLink)) return t.driveLink;
  return workflowOf(t.workflow) === "design" && finalLink(t.frameioLink) ? t.frameioLink : null;
}
