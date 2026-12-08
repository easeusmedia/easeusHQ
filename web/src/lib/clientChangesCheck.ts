import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";
import { frameioConnected, shareComments, shareIdFrom } from "./frameio";
import { claudeJson, claudeKey } from "./claude";
import { ourComment } from "./frameioFeedback";
import { parseStageChange } from "./stages";
import { linkDeliverables } from "./deliverableLink";
import { dayOf } from "./editorKpi";
import { changeNotes, movesBack, openChanges, unread, type Read } from "./clientChanges.ts";

// The client's changes (Abhishek, 4 Dec 2026): what went to them for
// approval stays done, and a new task revises it: the same name (Abhishek,
// 8 Dec 2026: "Reel 4", never "Reel 4 Revised"), person, project and kind
// of work, its file and Frame.io link handed on, in Revision requested with
// the changes as its notes, due today. Made from the
// comments on its Frame.io link (lib/clientChanges openChanges), read by
// Claude (Haiku, through the meter): a comment it can't make out counts as a
// change too, so nothing the client asked for is missed. Each comment is read
// once. Or by hand: a move from Sent for client approval to Revision
// requested (actions changeStatus). Nothing here writes to Frame.io.

// The revision of a task; its id, or null when it has one already.
// newId: given ahead, so an undo can take the new task away again
export async function reviseTask(id: string, { notes, actorId, newId = randomUUID() }: { notes: string | null; actorId: string; newId?: string }): Promise<string | null> {
  const t = await prisma.task.findUnique({ where: { id }, include: { tags: { select: { id: true } }, revisedAs: { select: { id: true } } } });
  if (!t || t.revisedAs) return null;
  try {
    await prisma.$transaction([
      prisma.task.create({
        data: {
          id: newId,
          revisionOfId: t.id,
          projectId: t.projectId,
          assignedToId: t.assignedToId,
          title: t.title,
          originalTitle: t.originalTitle,
          status: "revision_requested",
          reviewNotes: notes,
          workflow: t.workflow,
          internal: t.internal,
          teamId: t.teamId,
          createdById: actorId,
          frameioLink: t.frameioLink,
          rawLink: t.rawLink,
          referenceLink: t.referenceLink,
          assetLink: t.assetLink,
          editingNotes: t.editingNotes,
          dueDate: new Date(`${dayOf(new Date())}T00:00:00Z`),
          deliveryDate: t.deliveryDate,
          postDate: t.postDate,
          tags: { connect: t.tags },
        },
      }),
      // its file goes with it, to be filled when the revision is delivered
      prisma.projectAsset.updateMany({ where: { taskId: t.id }, data: { taskId: newId } }),
      prisma.activityLog.create({ data: { actorId, action: "created", entity: "Task", entityId: newId } }),
    ]);
  } catch (err) {
    // revised meanwhile (one revision each)
    if ((err as { code?: string }).code === "P2002") return null;
    throw err;
  }
  await linkDeliverables([newId]).catch(() => {});
  return newId;
}

const CHECKED = "clientChanges.checkedAt";
const SEEN = (taskId: string) => `clientChanges.seen:${taskId}`;
// how often a page load may check (Home); the nightly job checks too
const EVERY_MS = 10 * 60_000;

const SYSTEM = `An agency sent a piece of work (a video, reel, trailer, thumbnail or design) to its client for approval on Frame.io. You get the comments left on it since then. Many are in Hinglish (Hindi in Roman letters mixed with English) or are short fragments.

changes: true if any comment asks for something to be changed, fixed, added or removed, however small, or asks a question that needs a change to answer. Approval, praise, thanks, or a reply that only acknowledges is not a change.
understood: false if you can't make out what a comment means, or whether it asks for a change.`;

const SCHEMA = {
  type: "object",
  properties: { changes: { type: "boolean" }, understood: { type: "boolean" } },
  required: ["changes", "understood"],
  additionalProperties: false,
};

// What Claude makes of the comments on one piece of work
export function readComments(title: string, comments: { text: string; byClient: boolean }[]): Promise<Read> {
  return claudeJson<Read>({
    system: SYSTEM,
    prompt: `The work: "${title}"\nThe comments, one per line:\n${comments.map((c) => JSON.stringify({ from: c.byClient ? "client" : "our team", comment: c.text })).join("\n")}`,
    schema: SCHEMA,
    maxTokens: 100,
  });
}

// Every task with the client; the titles of those revised
export async function checkClientChanges(): Promise<string[]> {
  if (!(await frameioConnected()) || !(await claudeKey())) return [];
  const [tasks, users] = await Promise.all([
    prisma.task.findMany({
      where: { status: "sent_for_client_approval", revisedAs: { is: null }, frameioLink: { not: null }, project: { client: { status: "current" } } },
      select: { id: true, title: true, frameioLink: true, handedOffAt: true, assignedToId: true, createdById: true },
    }),
    prisma.user.findMany({ select: { email: true } }),
  ]);
  if (!tasks.length) return [];
  const isOurs = ourComment(users.map((u) => u.email));
  const [logs, seenRows] = await Promise.all([
    prisma.activityLog.findMany({ where: { entity: "Task", entityId: { in: tasks.map((t) => t.id) } }, select: { entityId: true, action: true, actorId: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    prisma.appSetting.findMany({ where: { key: { in: tasks.map((t) => SEEN(t.id)) } } }),
  ]);
  // who last sent each to the client: its revision is made under them
  const sentBy = new Map<string, string>();
  const firstSent = new Map<string, Date>();
  for (const l of logs) {
    if (parseStageChange(l.action)?.to !== "sent_for_client_approval") continue;
    sentBy.set(l.entityId, l.actorId);
    if (!firstSent.has(l.entityId)) firstSent.set(l.entityId, l.createdAt);
  }
  const seen = new Map(seenRows.map((r) => [r.key, JSON.parse(r.value) as string[]]));

  async function check(t: (typeof tasks)[number]): Promise<boolean> {
    // since it first reached the client (else its handoff, set once)
    const withClient = firstSent.get(t.id) ?? t.handedOffAt;
    const by = sentBy.get(t.id) ?? t.assignedToId ?? t.createdById;
    const share = withClient && by ? await shareIdFrom(t.frameioLink!) : null;
    if (!withClient || !by || !share) return false;
    const was = seen.get(SEEN(t.id)) ?? [];
    const open = openChanges(await shareComments(share), withClient).map((c) => ({ ...c, byClient: !isOurs(c) }));
    const fresh = unread(open, was);
    if (!fresh.length) return false;
    const read = await readComments(t.title, fresh);
    const value = JSON.stringify([...was, ...fresh.map((c) => c.id)]);
    await prisma.appSetting.upsert({ where: { key: SEEN(t.id) }, create: { key: SEEN(t.id), value }, update: { value } });
    if (!movesBack(read)) return false;
    return !!(await reviseTask(t.id, { notes: changeNotes(open), actorId: by }));
  }

  // a few at a time, so Frame.io isn't leaned on; one failing doesn't stop the rest
  const revised: string[] = [];
  for (let i = 0; i < tasks.length; i += 4) {
    const batch = tasks.slice(i, i + 4);
    const done = await Promise.all(batch.map((t) => check(t).catch((err) => (console.error(`client changes: ${t.title}:`, err), false))));
    revised.push(...batch.filter((_, j) => done[j]).map((t) => t.title));
  }
  return revised;
}

// From a page load: at most every 10 minutes, claimed first so two pages
// opened together don't both check
export async function checkClientChangesIfDue(now = new Date()): Promise<void> {
  const last = await prisma.appSetting.findUnique({ where: { key: CHECKED } });
  if (last && now.getTime() - Date.parse(last.value) < EVERY_MS) return;
  const value = now.toISOString();
  const claimed = last
    ? (await prisma.appSetting.updateMany({ where: { key: CHECKED, value: last.value }, data: { value } })).count > 0
    : await prisma.appSetting.create({ data: { key: CHECKED, value } }).then(
        () => true,
        () => false,
      );
  if (claimed) await checkClientChanges().catch((err) => console.error("client changes:", err));
}
