import { prisma } from "./prisma";
import { frameioConnected, shareComments, shareIdFrom } from "./frameio";
import { claudeJson, claudeKey } from "./claude";
import { ourComment } from "./frameioFeedback";
import { clientChangeAction, parseStageChange } from "./stages";
import { refreshVideoScores } from "./videoScores";
import { linkDeliverables } from "./deliverableLink";
import { changeNotes, movesBack, unread, type Read } from "./clientChanges.ts";

// The client's changes from Frame.io (Abhishek, 4 Dec 2026): a task with the
// client for approval goes back to Revision requested, and so onto its
// person's list, once the comments left on its Frame.io link since it was
// sent ask for a change. Claude (Haiku, through the meter) reads them; a
// comment it can't make out counts as a change too, so nothing the client
// asked for is missed. Each comment is read once. Nothing here writes to Frame.io.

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

// Every task with the client; the titles of those moved back
export async function checkClientChanges(): Promise<string[]> {
  if (!(await frameioConnected()) || !(await claudeKey())) return [];
  const [tasks, users] = await Promise.all([
    prisma.task.findMany({
      where: { status: "sent_for_client_approval", frameioLink: { not: null }, project: { client: { status: "current" } } },
      select: { id: true, title: true, frameioLink: true },
    }),
    prisma.user.findMany({ select: { email: true } }),
  ]);
  if (!tasks.length) return [];
  const isOurs = ourComment(users.map((u) => u.email));
  const [logs, seenRows] = await Promise.all([
    prisma.activityLog.findMany({ where: { entity: "Task", entityId: { in: tasks.map((t) => t.id) } }, select: { entityId: true, action: true, actorId: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    prisma.appSetting.findMany({ where: { key: { in: tasks.map((t) => SEEN(t.id)) } } }),
  ]);
  // when, and by whom, each was last sent to the client: the move back is logged under them
  const sent = new Map<string, { at: Date; by: string }>();
  for (const l of logs) if (parseStageChange(l.action)?.to === "sent_for_client_approval") sent.set(l.entityId, { at: l.createdAt, by: l.actorId });
  const seen = new Map(seenRows.map((r) => [r.key, JSON.parse(r.value) as string[]]));

  async function check(t: (typeof tasks)[number]): Promise<boolean> {
    const to = sent.get(t.id);
    const share = to ? await shareIdFrom(t.frameioLink!) : null;
    if (!to || !share) return false;
    const was = seen.get(SEEN(t.id)) ?? [];
    const since = (await shareComments(share)).filter((c) => new Date(c.createdAt) >= to.at).map((c) => ({ ...c, byClient: !isOurs(c) }));
    const fresh = unread(since, to.at, was);
    if (!fresh.length) return false;
    const read = await readComments(t.title, fresh);
    const value = JSON.stringify([...was, ...fresh.map((c) => c.id)]);
    await prisma.appSetting.upsert({ where: { key: SEEN(t.id) }, create: { key: SEEN(t.id), value }, update: { value } });
    if (!movesBack(read)) return false;
    // only if it's still with the client: someone may have moved it meanwhile
    const { count } = await prisma.task.updateMany({
      where: { id: t.id, status: "sent_for_client_approval" },
      data: { status: "revision_requested", revisionCount: { increment: 1 }, reviewNotes: changeNotes(since) },
    });
    if (!count) return false;
    await prisma.activityLog.create({ data: { actorId: to.by, action: clientChangeAction(), entity: "Task", entityId: t.id } });
    await refreshVideoScores([t.id]).catch(() => {});
    await linkDeliverables([t.id]).catch(() => {});
    return true;
  }

  // a few at a time, so Frame.io isn't leaned on; one failing doesn't stop the rest
  const moved: string[] = [];
  for (let i = 0; i < tasks.length; i += 4) {
    const batch = tasks.slice(i, i + 4);
    const done = await Promise.all(batch.map((t) => check(t).catch((err) => (console.error(`client changes: ${t.title}:`, err), false))));
    moved.push(...batch.filter((_, j) => done[j]).map((t) => t.title));
  }
  return moved;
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
