"use server";

import { revalidatePath, updateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getViewer } from "@/lib/viewer";
import { getRealUserId } from "@/lib/auth";
import { dayOf } from "@/lib/editorKpi";
import { POPUP_KEY } from "./notices";
import { isFounder, isLead } from "@/lib/scope";
import { calendarAccount, canReadShared, createMeeting, forgetCalendarToken, MEETINGS_TAG, myCalendarKeys, sharedCalendarKey } from "@/lib/googleCalendar";
import { withUndo } from "@/lib/undo";
import { clientBatches } from "@/lib/invoiceBatches";
import { NOTICE_STATE_KEY, readNoticeState, withDecision, type NoticeDecision } from "@/lib/noticeState";
import { createWorkTask } from "../my-tasks/actions";

// A town hall or group meeting, made from Home: into easeus.media@gmail.com's
// calendar with a Meet link, and an invite to each person picked. Only a
// Founder makes one; the people are checked against the team, never taken
// as addresses from the form.
export async function scheduleMeeting(input: { title: string; day: string; time: string; minutes: number; people: string[]; note: string }): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me || !(isFounder(me) || isLead(me))) return { error: "Only Level 1 and Level 2 can schedule a meeting." };
  const title = input.title.trim();
  if (!title) return { error: "Give the meeting a name." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || !/^\d{2}:\d{2}$/.test(input.time)) return { error: "Pick a day and a time." };
  const minutes = Math.min(Math.max(Math.round(input.minutes), 15), 8 * 60);
  const start = new Date(`${input.day}T${input.time}:00+05:30`);
  if (Number.isNaN(start.getTime())) return { error: "That time isn't valid." };

  const people = await prisma.user.findMany({ where: { id: { in: input.people }, employment: { not: "former" } }, select: { email: true } });
  try {
    await createMeeting({ title, start, end: new Date(start.getTime() + minutes * 60_000), attendees: people.map((p) => p.email), description: input.note.trim() });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Google Calendar didn't take the meeting." };
  }
  // the held week's list is out of date now: the next render asks Google again
  updateTag(MEETINGS_TAG);
  revalidatePath("/home");
  return {};
}

// A line on Home's Notices, for Level 1: a reminder, a deadline, anything
export async function addNotice(body: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me || !isFounder(me)) return { error: "Only Level 1 can add a notice." };
  const text = body.trim();
  if (!text) return { error: "Write the notice first." };
  await withUndo((n) => [{ table: "Notice", id: n.id }], () => prisma.notice.create({ data: { body: text.slice(0, 500), by: me.name } }), { label: "Added a notice" });
  revalidatePath("/home");
  return {};
}

// Clearing a notice: your own, or (Level 1) any, so it works in View as too,
// where a save runs as the real person
export async function clearNotice(id: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  await withUndo([{ table: "Notice", id }], () => prisma.notice.deleteMany({ where: isFounder(me) ? { id } : { id, forId: me.id } }), { label: "Cleared a notice" });
  revalidatePath("/home");
  return {};
}

// The day's notices window closed: not again today (home/notices
// noticesPopupDue). Only for the person themselves, not Level 1 looking as them.
export async function noticesSeen(): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me || (await getRealUserId()) !== me.id) return {};
  const key = POPUP_KEY(me.id);
  const value = dayOf(new Date());
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  return {};
}

// Hiding a notice the app works out for Level 1 (contracts waiting, an
// invoice due, client messages): it's kept hidden, for this person, until
// what it says changes ("2 contracts" after "1 contract" shows again). The
// list is read by home/page.tsx under the same key.
export async function hideNotice(key: string, text: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  const at = `home.hiddenNotices:${me.id}`;
  const row = await prisma.appSetting.findUnique({ where: { key: at } });
  const hidden: string[] = row ? JSON.parse(row.value) : [];
  // the latest few are plenty: an old one that's back to the same words can show again
  const value = JSON.stringify([...hidden.filter((h) => h !== `${key}|${text}`), `${key}|${text}`].slice(-50));
  await prisma.appSetting.upsert({ where: { key: at }, create: { key: at, value }, update: { value } });
  revalidatePath("/home");
  return {};
}

// Level 1 and 2 annotate and pass on the notices they get (12 Oct 2026)
const upper = (u: { role: string; email?: string | null }) => isFounder(u) || isLead(u);
// theirs, or (Level 1) one of Level 1's own notes
const theirs = (me: { id: string; role: string; email?: string | null }, n: { forId: string | null }) => n.forId === me.id || (n.forId === null && isFounder(me));

// A remark of their own on a notice they got; empty clears it
export async function setNoticeRemark(id: string, text: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me || !upper(me)) return { error: "Only Level 1 and Level 2 can add a remark." };
  const notice = await prisma.notice.findUnique({ where: { id }, select: { forId: true } });
  if (!notice || !theirs(me, notice)) return { error: "That notice isn't yours." };
  await withUndo([{ table: "Notice", id }], () => prisma.notice.update({ where: { id }, data: { remark: text.trim().slice(0, 1000) || null } }), { label: "Edited the remark on a notice" });
  revalidatePath("/home");
  return {};
}

// Passing a notice on: each person picked gets it in their Notices, saying
// who forwarded it and with the forwarder's remark, if they wrote one. A
// notice the app works out (contracts waiting, an invoice due) goes as its
// words.
// remark: what they write as they forward it (Ashmit, 2 Dec 2026), else
// the remark already on it
export async function forwardNotice(from: { id?: string; text?: string }, userIds: string[], remark?: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me || !upper(me)) return { error: "Only Level 1 and Level 2 can forward a notice." };
  const to = await prisma.user.findMany({ where: { id: { in: userIds, not: me.id }, employment: { not: "former" } }, select: { id: true } });
  if (!to.length) return { error: "Pick who to forward it to." };
  const original = from.id ? await prisma.notice.findUnique({ where: { id: from.id } }) : null;
  if (from.id && (!original || !theirs(me, original))) return { error: "That notice isn't yours." };
  const body = original?.body ?? from.text?.trim().slice(0, 500);
  if (!body) return { error: "There's nothing to forward." };
  await withUndo(
    (made) => made.map((n) => ({ table: "Notice", id: n.id })),
    () =>
      prisma.notice.createManyAndReturn({
        select: { id: true },
        data: to.map((p) => ({
          forId: p.id,
          body,
          kind: original?.kind ?? "note",
          taskId: original?.taskId ?? null,
          workTaskId: original?.workTaskId ?? null,
          forwardedBy: me.name,
          forwardRemark: remark?.trim().slice(0, 1000) || original?.remark || null,
        })),
      }),
    { label: "Forwarded a notice" },
  );
  revalidatePath("/home");
  return {};
}

// ---------- what's decided about a notice (lib/noticeState) ----------
// Every notice ends as Done, a task, Later, or dismissed (Ashmit, 2 Dec 2026).

async function decide(userId: string, key: string, d: Omit<NoticeDecision, "at">) {
  const at = NOTICE_STATE_KEY(userId);
  const row = await prisma.appSetting.findUnique({ where: { key: at } });
  const value = JSON.stringify(withDecision(readNoticeState(row?.value), key, d, dayOf(new Date())));
  await prisma.appSetting.upsert({ where: { key: at }, create: { key: at, value }, update: { value } });
}

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

// Later: hidden until that day, then back as new
export async function noticeLater(key: string, day: string): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  if (!isDay(day) || day <= dayOf(new Date())) return { error: "Pick a day after today." };
  await decide(me.id, key, { later: day });
  revalidatePath("/home");
  return {};
}

// A bill reminder's key (lib/billingReminders): its client, and the batch
// ("batch-9") or month ("2026-12") it's for
const BILL = /^[mb]([0-9a-f-]{36}):(batch-\d+|\d{4}-\d{2})$/;

// Done: handled. A bill reminder is marked invoiced on its projects (sent,
// not paid yet), so the client's page and Finance say so too; a saved
// notice goes; one the app works out stays off for good
export async function noticeDone(n: { key: string; id?: string }): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  if (n.id) return clearNotice(n.id);
  const bill = BILL.exec(n.key);
  if (bill && isFounder(me)) {
    const client = await prisma.client.findUnique({
      where: { id: bill[1] },
      select: { billingCadence: true, billingDayOfMonth: true, billingMilestoneCount: true, billingSizes: true, projects: { select: { id: true, status: true, completedAt: true, createdAt: true, invoiceBatch: true, invoiceStatus: true } } },
    });
    if (client) {
      const rule = { cadence: client.billingCadence, dayOfMonth: client.billingDayOfMonth, every: client.billingMilestoneCount, sizes: client.billingSizes };
      const batch = clientBatches(client.projects, rule, dayOf(new Date())).find((b) => b.key === bill[2]);
      const unmarked = client.projects.filter((p) => batch?.ids.includes(p.id) && !p.invoiceStatus).map((p) => p.id);
      if (unmarked.length)
        await withUndo(
          unmarked.map((id) => ({ table: "Project", id })),
          () => prisma.project.updateMany({ where: { id: { in: unmarked } }, data: { invoiceStatus: "unpaid" } }),
          { label: "Marked a batch invoiced" },
        );
    }
  }
  await decide(me.id, n.key, { done: true });
  revalidatePath("/home");
  return {};
}

// A task made from a notice: for them or (Level 1 and 2) someone they can
// give work to, with the client it's about. The person given it hears about
// it in their Notices; the notice shows who has it until it's done.
export async function noticeToTask(
  n: { key: string; clientId?: string },
  input: { title: string; assignedToId: string; due: string },
): Promise<{ error?: string }> {
  const me = await getViewer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  const title = input.title.trim();
  if (!title) return { error: "Give the task a name." };
  if (input.due && !isDay(input.due)) return { error: "Pick a due date." };
  const someoneElse = input.assignedToId && input.assignedToId !== me.id;
  if (someoneElse && !upper(me)) return { error: "Only Level 1 and Level 2 can give a task to someone." };
  const made = await createWorkTask({
    title: title.slice(0, 300),
    notes: "",
    dueDate: input.due,
    assignedToId: input.assignedToId || me.id,
    clientId: n.clientId,
    projectId: "",
    links: [],
    attachments: [],
  });
  if (made.error || !made.id) return { error: made.error ?? "The task wasn't made. Try again." };
  const task = await prisma.workTask.findUnique({ where: { id: made.id }, select: { assignedToId: true } });
  if (task && task.assignedToId !== me.id)
    await prisma.notice.create({ data: { forId: task.assignedToId, kind: "shared", body: `${me.name} gave you a task: ${title.slice(0, 300)}`, workTaskId: made.id } });
  await decide(me.id, n.key, { task: made.id });
  revalidatePath("/home");
  return {};
}

// Someone's own calendar off their Home: whoever is really signed in, never
// the person Level 1 is looking as (lib/googleCalendar)
export async function disconnectMyCalendar(): Promise<{ error?: string }> {
  const id = await getRealUserId();
  if (!id) return { error: "Please sign in again." };
  const keys = myCalendarKeys(id);
  await prisma.appSetting.deleteMany({ where: { key: { in: [...Object.values(keys), sharedCalendarKey(id)] } } });
  forgetCalendarToken(id);
  updateTag(MEETINGS_TAG);
  revalidatePath("/home");
  return {};
}

// Someone's own calendar on their Home, shared in Google Calendar with the
// company's account (lib/googleCalendar sharedCalendar): kept once that
// account can read it. Only ever their own, as whoever is really signed in.
export async function shareMyCalendar(address: string): Promise<{ error?: string }> {
  const id = await getRealUserId();
  if (!id) return { error: "Please sign in again." };
  const email = address.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter the email address of your Google Calendar." };
  const company = await calendarAccount();
  if (company === null) return { error: "The company calendar isn't connected yet." };
  if (!(await canReadShared(email))) return { error: `${company || "The company account"} can't see that calendar yet. Share it in Google Calendar first, then add it again.` };
  await prisma.appSetting.upsert({ where: { key: sharedCalendarKey(id) }, create: { key: sharedCalendarKey(id), value: email }, update: { value: email } });
  updateTag(MEETINGS_TAG);
  revalidatePath("/home");
  return {};
}
