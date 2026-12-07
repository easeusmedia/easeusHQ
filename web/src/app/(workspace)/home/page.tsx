import { redirect } from "next/navigation";
import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { getViewer } from "@/lib/viewer";
import { getRealUserId } from "@/lib/auth";
import { getAllUsers, assignOptionsFor } from "@/lib/users";
import { assigneeWhere, DEPT, effectiveRole, isFounder, isLead, isMember, seesClients, seesTeamWork } from "@/lib/scope";
import { inHand } from "@/lib/history";
import { LIVE_TASK, OWN_DONE } from "@/lib/workflow";
import { STAGE, stageLabel, stageMeaning } from "@/lib/stages";
import { WORK_TASK_STAGE } from "@/lib/workTaskStages";
import { addDays, dayOf, daysBetween, mondayOf, shortDay } from "@/lib/editorKpi";
import { graceDue } from "@/lib/overdue";
import { DRIVE_SETTINGS } from "@/lib/drive";
import { calendarAccount, calendarAllowedKey, listMeetings, listMyWeek, type Meeting, myCalendarApp } from "@/lib/googleCalendar";
import { sweepIfDue } from "@/lib/taskTrack";
import { checkClientChangesIfDue } from "@/lib/clientChangesCheck";
import { PUBLIC_CLIENT_SELECT, PUBLIC_USER_SELECT } from "@/lib/publicUser";
import { billingReminders } from "@/lib/billingReminders";
import { applyNoticeState, NOTICE_STATE_KEY, readNoticeState } from "@/lib/noticeState";
import { loadWork, ROLE_KINDS_SELECT, roleKinds } from "../workData";
import { HomeView, type HomeItem, type Notice } from "./HomeView";
import { noticeOf, noticesPopupDue } from "./notices";
import { homeNumbers } from "./numbers";
import { SHOWN_PROJECT } from "@/lib/projectOrder";

export const dynamic = "force-dynamic";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Everyone's Home, as far as they may see: Level 1 the whole company,
// Level 2 their departments, Level 3 their own work. The work in motion
// down the left; their own tasks, the week's meetings and their notices on
// the right. ?week= moves the calendar.
export default async function HomePage({ searchParams }: { searchParams: Promise<{ week?: string; calendarError?: string }> }) {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  // Sales alone: its own dashboard is their home (Abhishek, 3 Nov 2026)
  if (!seesClients(viewer)) redirect("/org/sales");
  const full = isFounder(viewer);
  const member = isMember(viewer);
  const { week, calendarError } = await searchParams;
  const now = new Date();
  const today = dayOf(now);
  const monday = mondayOf(/^\d{4}-\d{2}-\d{2}$/.test(week ?? "") ? week! : today);
  // their own work and what they've been added to; a Level 2 their departments' too
  const scope = assigneeWhere(viewer);

  // the week's meetings, when a calendar is connected; what went wrong, if
  // it did. `who` null is the company's calendar, else someone's own
  const weekFrom = new Date(`${monday}T00:00:00+05:30`);
  const weekTo = new Date(`${addDays(monday, 7)}T00:00:00+05:30`);
  // what went wrong with Google, in plain words (its own name project
  // numbers and console links)
  const problem = (err: unknown, own: boolean) => {
    const why = err instanceof Error ? err.message : "";
    return /has not been used|is disabled/i.test(why)
      ? "Google Calendar is switched off for the app's Google project. Turn on the Google Calendar API in Google Cloud, then reload."
      : /invalid_grant|refresh/i.test(why)
        ? own
          ? "Your calendar connection has expired. Connect it again below."
          : "The Google Calendar connection has expired. Connect it again from Integrations."
        : "Google Calendar didn't answer. Try again in a minute.";
  };
  // the week's meetings on the company's calendar, when it's connected
  const week7 = async (): Promise<{ account: string | null; meetings: Meeting[]; error: string | null }> => {
    const account = await calendarAccount();
    if (account === null) return { account, meetings: [], error: null };
    try {
      return { account, meetings: await listMeetings(weekFrom, weekTo), error: null };
    } catch (err) {
      return { account, meetings: [], error: problem(err, false) };
    }
  };
  // their own beside it (Ashmit, 2 Dec 2026): every calendar they show and
  // their Google Tasks (lib/googleCalendar listMyWeek). Only when it's really
  // them, never while Level 1 is looking as someone.
  const myWeek = async () => {
    const none = { account: null as string | null, meetings: [] as Meeting[], error: null as string | null, reconnect: false, tasksOff: false };
    if ((await getRealUserId()) !== viewer.id) return { ...none, real: false };
    const [account, allowed] = await Promise.all([calendarAccount(viewer.id), prisma.appSetting.findUnique({ where: { key: calendarAllowedKey(viewer.id) } })]);
    if (account === null) return { ...none, real: !!allowed };
    try {
      return { ...none, ...(await listMyWeek(weekFrom, weekTo, viewer.id)), account, real: true };
    } catch (err) {
      return { ...none, account, error: problem(err, true), real: true };
    }
  };

  // all of it side by side, Google included: nothing here waits on anything else
  const [tasks, work, users, teams, kinds, calendar, own, googleApp, mineApp, mine, extras, , productionLevel3, popupDue, realId, numbers, stateRow] = await Promise.all([
    prisma.task.findMany({
      where: { AND: [LIVE_TASK, scope] },
      include: { assignedTo: { select: PUBLIC_USER_SELECT }, tags: true, project: { include: { client: { select: PUBLIC_CLIENT_SELECT } } }, team: { select: { name: true } }, shares: { where: { userId: viewer.id }, select: { id: true } } },
      orderBy: { dueDate: "asc" },
    }),
    loadWork(viewer, member ? "mine" : "all", { withQueue: false }),
    getAllUsers(),
    prisma.team.findMany({ select: { slug: true, name: true } }),
    // Add task offers Production's kinds of work to whoever does them
    prisma.jobTitle.findMany({
      where: { holders: { some: { id: viewer.id } }, team: { slug: "production" } },
      select: ROLE_KINDS_SELECT,
    }),
    week7(),
    myWeek(),
    prisma.appSetting.findUnique({ where: { key: DRIVE_SETTINGS.clientId } }),
    myCalendarApp(),
    // notices for this person
    prisma.notice.findMany({ where: { OR: [{ forId: viewer.id }, ...(full ? [{ forId: null }] : [])] }, orderBy: { createdAt: "desc" }, take: 40 }),
    full ? levelOneNotices(today, viewer.id) : [],
    // the night's overdue check, if it hasn't run today. Any notices it
    // makes arrive with the live refresh its own writes set off.
    sweepIfDue(),
    // the Level 3s in Production, whose lists hold only what's in hand (lib/history inHand)
    prisma.user.findMany({ where: { role: "employee", departments: { some: { slug: DEPT.production } } }, select: { id: true } }),
    // the day's first look: the notices in a window (home/notices)
    noticesPopupDue(viewer.id, today),
    getRealUserId(),
    // the numbers across the top (home/numbers)
    homeNumbers(viewer, today),
    // what they've decided about their notices (lib/noticeState)
    prisma.appSetting.findUnique({ where: { key: NOTICE_STATE_KEY(viewer.id) } }),
  ]);

  // the notices are on screen now: seen, but marked new this once (the
  // number on Home stays until each is cleared). Not while Level 1 is looking as someone else.
  // Every one still there is new again the first time each day (Abhishek, 28 Nov 2026)
  const fresh = new Set(mine.filter((n) => !n.readAt || dayOf(n.readAt) < today).map((n) => n.id));
  // Marked once the page has been sent, so it doesn't hold the page up.
  if (fresh.size && realId === viewer.id) {
    const seen = [...fresh];
    after(() => prisma.notice.updateMany({ where: { id: { in: seen } }, data: { readAt: new Date() } }).catch(() => {}));
  }

  // the client's Frame.io comments on work with them: changes bring it back
  // to Revision requested (lib/clientChangesCheck), after the page has gone
  after(() => checkClientChangesIfDue());

  const departmentName = new Map(teams.map((t) => [t.slug, t.name]));
  // the admins' own work isn't the team's to follow (Abhishek, 20 Oct 2026):
  // left off Home, except for the admin themselves
  const admins = new Set(users.filter((u) => u.role === "admin" && u.id !== viewer.id).map((u) => u.id));
  // A Level 3's work on Home, their own list and the team's Work in progress
  // alike, is only what they're editing now (Abhishek, 24 Oct 2026): Editing,
  // or back with them for a revision. Queued for later, sent for approval or
  // past it, it stays on the board's queue only
  const level3 = new Set(users.filter((u) => isMember(u)).map((u) => u.id));
  const withThem = (s: string) => s === "editing" || s === "revision_requested";
  // In Production, also what's set for today or already late, and to-dos the
  // same way (Abhishek, 26 Oct 2026): nothing queued for a later day
  const editors = new Set(productionLevel3.map((u) => u.id));
  const dueOf = (t: (typeof tasks)[number]) => (t.dueDate && !t.handedOffAt ? dayOf(t.dueDate) : null);
  // Final export ready is anyone else's part done (Abhishek, 23 Oct 2026),
  // and with the client for approval too (4 Dec 2026, lib/workflow OWN_DONE):
  // off their own list, still in the team's work and on the board's queue
  const onHome = (t: (typeof tasks)[number]) =>
    t.assignedToId && editors.has(t.assignedToId)
      ? inHand({ kind: "task", status: t.status, due: dueOf(t) }, today)
      : t.assignedToId && level3.has(t.assignedToId)
        ? withThem(t.status)
        : !OWN_DONE.includes(t.status) || (!member && t.assignedToId !== viewer.id);
  const items: HomeItem[] = [
    ...tasks.filter(onHome).map((t) => ({
      key: `t${t.id}`,
      id: t.id,
      source: "task" as const,
      workflow: t.workflow,
      title: t.title,
      status: stageLabel(t.status, t.workflow),
      meaning: stageMeaning(t.status, t.workflow),
      pill: STAGE[t.status].pill,
      // its completion date is met once it first reaches the client; in
      // its 3 PM grace, not late yet (lib/overdue graceDue)
      ...graceDue(dueOf(t), t.createdAt),
      delivery: t.deliveryDate ? dayOf(t.deliveryDate) : null,
      client: t.project.client.name,
      department: t.team?.name ?? null,
      person: t.assignedTo,
      strikes: t.strikes,
      task: t,
    })),
    ...work.tasks.filter((t) => !editors.has(t.assignedTo.id) || inHand({ kind: "work", status: t.status, due: t.dueDate }, today)).map((t) => ({
      key: `w${t.id}`,
      id: t.id,
      source: "work" as const,
      workflow: "todo",
      title: t.title,
      status: WORK_TASK_STAGE[t.status].label,
      meaning: WORK_TASK_STAGE[t.status].meaning,
      pill: WORK_TASK_STAGE[t.status].pill,
      ...graceDue(t.dueDate, t.createdAt),
      delivery: null,
      client: t.project?.client.name ?? null,
      department: t.teamSlug ? (departmentName.get(t.teamSlug) ?? null) : null,
      person: { id: t.assignedTo.id, name: t.assignedTo.name },
      strikes: t.strikes ?? 0,
      todo: t,
    })),
  ].filter((i) => !admins.has(i.person?.id ?? ""));

  // Late tasks, as Work in progress counts its Overdue (home/numbers)
  const late = items.filter((i) => i.due && i.due < today).length;
  const shownNumbers = numbers.groups.map((g) => ({ ...g, items: g.items.map((n) => (n.key === "late" ? { ...n, value: late, alarm: late > 0 } : n)) }));

  // what they've decided about each (lib/noticeState): done and Later off,
  // a task's line under it, the pressing ones first
  const all: Notice[] = [
    ...extras,
    ...mine.map((n) => noticeOf(n, fresh.has(n.id))),
  ];
  const decided = readNoticeState(stateRow?.value);
  const taskIds = Object.values(decided).flatMap((d) => (d.task ? [d.task] : []));
  const linked = taskIds.length
    ? await prisma.workTask.findMany({ where: { id: { in: taskIds } }, select: { id: true, status: true, dueDate: true, assignedTo: { select: { id: true, name: true } } } })
    : [];
  const { shown: notices, back } = applyNoticeState(
    all,
    decided,
    new Map(linked.map((t) => [t.id, { done: t.status === "done", due: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null, who: t.assignedTo.id === viewer.id ? "You" : t.assignedTo.name.split(" ")[0] }])),
    today,
  );
  // a Later that's come: back now, so off the list of decisions
  if (back.length && realId === viewer.id) {
    after(async () => {
      const key = NOTICE_STATE_KEY(viewer.id);
      const row = await prisma.appSetting.findUnique({ where: { key } });
      const next = readNoticeState(row?.value);
      // only the Later goes: a remark or task on it stays
      for (const k of back) if (next[k]) delete next[k].later;
      await prisma.appSetting.update({ where: { key }, data: { value: JSON.stringify(next) } }).catch(() => {});
    });
  }

  // IST, where everyone is
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <HomeView
      greeting={`${greeting}, ${viewer.name.split(" ")[0]}`}
      today={today}
      monday={monday}
      meId={viewer.id}
      // a Level 3's work is all their own: no separate My tasks
      showMine={!member}
      // Level 1 and 2 schedule meetings
      canMeet={full || isLead(viewer)}
      canNote={full}
      // Level 1 and 2 remark on and forward their notices
      canForward={full || isLead(viewer)}
      numbers={shownNumbers}
      clients={numbers.clients}
      newClients={numbers.newClients}
      // a person's name in Work in progress opens their Team work
      teamWork={seesTeamWork(viewer)}
      items={items}
      notices={notices}
      // not while Level 1 is looking as someone else
      popup={popupDue && realId === viewer.id}
      // the company's meetings and their own, each once (an invite shows on both)
      meetings={[...calendar.meetings, ...own.meetings.filter((m) => !calendar.meetings.some((c) => c.id === m.id))].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))}
      calendar={{
        connected: calendar.account !== null,
        error: calendar.error,
        clientId: googleApp?.value ?? "",
        mine: { can: own.real && !!mineApp, clientId: mineApp?.clientId ?? "", account: own.account, error: own.error, reconnect: own.reconnect, tasksOff: own.tasksOff },
        // back from Google without a connection (api/google/callback)
        connectError: calendarError ? calendarError.slice(0, 200) : null,
      }}
      people={users.filter((u) => u.employment === "active").map((u) => ({ id: u.id, name: u.name }))}
      composer={{
        projects: work.projects,
        assignees: work.assignable,
        kinds: roleKinds(kinds),
      }}
      env={{ editors: assignOptionsFor(viewer, users).map((u) => ({ id: u.id, name: u.name })), projects: work.projects, taskTags: work.taskTags, actingRole: effectiveRole(viewer), actingUserId: viewer.id }}
    />
  );
}

// What the app knows needs Level 1: invoices, clients due a bill,
// contracts waiting, client messages. Names only, never amounts: Home is
// seen beyond Level 1's eyes (Ashmit, 2 Dec 2026)
async function levelOneNotices(today: string, viewerId: string): Promise<Notice[]> {
  const [invoices, billing, contracts, messages, hiddenRow] = await Promise.all([
    prisma.invoice.findMany({ where: { status: { in: ["ready", "sent", "overdue"] } }, select: { id: true, number: true, status: true, dueDate: true, clientId: true, client: { select: { name: true } } } }),
    prisma.client.findMany({
      where: { status: "current", billingCadence: { not: null } },
      select: {
        id: true,
        name: true,
        slug: true,
        billingCadence: true,
        billingDayOfMonth: true,
        billingMilestoneCount: true,
        billingSizes: true,
        invoiceNames: true,
        invoices: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
        projects: { where: SHOWN_PROJECT, select: { id: true, status: true, completedAt: true, createdAt: true, invoiceBatch: true, invoiceStatus: true } },
      },
    }),
    prisma.contract.count({ where: { status: "draft" } }),
    prisma.clientFeedback.count({ where: { readAt: null } }),
    // the ones this person has cleared (home/actions.ts hideNotice)
    prisma.appSetting.findUnique({ where: { key: `home.hiddenNotices:${viewerId}` } }),
  ]);
  const hidden = new Set<string>(hiddenRow ? JSON.parse(hiddenRow.value) : []);
  // a batch when its last video is done, a month around its day (lib/billingReminders)
  const bills = billingReminders(
    billing.map(({ invoices: last, ...c }) => ({ ...c, lastInvoiceAt: last[0]?.createdAt ?? null })),
    today
  );
  const all: Notice[] = [
    ...invoices
      .filter((i) => i.status === "ready" || (i.dueDate && dayOf(i.dueDate) <= addDays(today, 3)))
      .map((i) => {
        const due = i.dueDate ? dayOf(i.dueDate) : null;
        const late = due ? daysBetween(due, today) : 0;
        const what = `${i.number ? `Invoice ${i.number}` : "An invoice"} for ${i.client.name}`;
        return {
          key: `i${i.id}`,
          kind: "invoice" as const,
          tone: late > 0 ? ("rose" as const) : ("amber" as const),
          text: i.status === "ready" ? `${what} is ready to send` : late > 0 ? `${what} is ${plural(late, "day")} overdue` : `${what} is due ${due === today ? "today" : `on ${shortDay(due!)}`}`,
          href: "/finance",
          clientId: i.clientId,
          taskTitle: `${i.status === "ready" ? "Send" : late > 0 ? "Chase" : "Follow up on"} ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
        };
      }),
    // done here marks the batch or month invoiced (home/actions noticeDone)
    ...bills.map(({ task, ...b }) => ({ ...b, taskTitle: task, doneLabel: "Mark invoiced", kind: "invoice" as const, tone: "amber" as const })),
    ...(contracts ? [{ key: "contracts", kind: "contract" as const, tone: "accent" as const, text: `${plural(contracts, "contract")} waiting for terms`, href: "/contracts" }] : []),
    ...(messages ? [{ key: "messages", kind: "message" as const, tone: "accent" as const, text: `${plural(messages, "new message")} from clients`, href: "/clients" }] : []),
  ];
  return all.filter((n) => !hidden.has(`${n.key}|${n.text}`));
}
