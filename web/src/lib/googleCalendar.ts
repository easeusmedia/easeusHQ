import { unstable_cache } from "next/cache";
import { prisma } from "./prisma";
import { DRIVE_SETTINGS } from "./drive";

// easeus.media@gmail.com's Google Calendar: its meetings on Home, and the
// town halls and group meetings made there, with a Meet link and invites.
// Connected under Integrations with the same Google app Drive uses, as its
// own connection (like Gmail's).

export const CALENDAR_SETTINGS = { refreshToken: "calendar.refreshToken", account: "calendar.account" } as const;
// Anyone's own calendar beside the company's (Ashmit, 2 Dec 2026): connected
// from the Calendar card on their Home, kept under their id, and read only
// for their own Home. `who` null throughout is the company's.
// `app`: the calendar app's client id, when it was made with that (MY_CALENDAR_APP)
export const myCalendarKeys = (userId: string) => ({ refreshToken: `calendar.refreshToken:${userId}`, account: `calendar.account:${userId}`, app: `calendar.app:${userId}` });
const keysOf = (who: string | null) => (who ? myCalendarKeys(who) : CALENDAR_SETTINGS);

// The Google app everyone's own calendar connects with (Abhishek, 3 Dec 2026):
// its own Google project under easeus.media@gmail.com, asking only to read
// calendars and tasks, so Google can verify it and nobody is warned. Until
// it's saved under Integrations the Drive app does it, and each connection
// keeps refreshing with the app it was made with.
export const MY_CALENDAR_APP = { clientId: "calendar.app.clientId", clientSecret: "calendar.app.clientSecret" } as const;
const APP_KEYS = [DRIVE_SETTINGS.clientId, DRIVE_SETTINGS.clientSecret, MY_CALENDAR_APP.clientId, MY_CALENDAR_APP.clientSecret];

// the app a new connection of someone's own is made with; `own` when it's the calendar app
export async function myCalendarApp(): Promise<{ clientId: string; clientSecret: string; own: boolean } | null> {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: APP_KEYS } } });
  const all = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (all[MY_CALENDAR_APP.clientId] && all[MY_CALENDAR_APP.clientSecret]) return { clientId: all[MY_CALENDAR_APP.clientId], clientSecret: all[MY_CALENDAR_APP.clientSecret], own: true };
  if (all[DRIVE_SETTINGS.clientId] && all[DRIVE_SETTINGS.clientSecret]) return { clientId: all[DRIVE_SETTINGS.clientId], clientSecret: all[DRIVE_SETTINGS.clientSecret], own: false };
  return null;
}

async function settings(who: string | null) {
  const k = keysOf(who);
  const app = who ? myCalendarKeys(who).app : null;
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: [k.refreshToken, k.account, ...APP_KEYS, ...(app ? [app] : [])] } },
  });
  const all = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const own = !!app && !!all[app] && all[app] === all[MY_CALENDAR_APP.clientId];
  return {
    refresh: all[k.refreshToken],
    account: all[k.account],
    clientId: own ? all[MY_CALENDAR_APP.clientId] : all[DRIVE_SETTINGS.clientId],
    clientSecret: own ? all[MY_CALENDAR_APP.clientSecret] : all[DRIVE_SETTINGS.clientSecret],
  };
}

// the connected address, or null when there's no connection
export async function calendarAccount(who: string | null = null): Promise<string | null> {
  const s = await settings(who);
  return s.refresh ? (s.account ?? "") : null;
}

const cached = new Map<string, { token: string; expires: number }>();
async function token(who: string | null): Promise<string> {
  const held = cached.get(who ?? "");
  if (held && held.expires > Date.now() + 60_000) return held.token;
  const s = await settings(who);
  if (!s.refresh) throw new Error("Google Calendar isn't connected.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: s.clientId ?? "",
      client_secret: s.clientSecret ?? "",
      refresh_token: s.refresh,
      grant_type: "refresh_token",
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error_description ?? "Google wouldn't refresh the Calendar connection.");
  cached.set(who ?? "", { token: body.access_token, expires: Date.now() + body.expires_in * 1000 });
  return body.access_token;
}

// a connection taken away: its token goes with it
export function forgetCalendarToken(who: string | null) {
  cached.delete(who ?? "");
}

// Google's answer, or its error: `scope` when the connection wasn't allowed
// to ask (connected before it asked for more), its own words otherwise
class GoogleError extends Error {
  constructor(message: string, readonly scope: boolean) {
    super(message);
  }
}
async function google<T>(url: string, who: string | null, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await token(who)}`, "Content-Type": "application/json" } });
  const body = await res.json();
  if (!res.ok) {
    const why: string = body?.error?.message ?? `Google answered ${res.status}.`;
    throw new GoogleError(why, res.status === 403 && /insufficient|scope/i.test(`${why} ${JSON.stringify(body?.error?.details ?? body?.error?.errors ?? "")}`));
  }
  return body as T;
}
async function calendar<T>(path: string, init?: RequestInit, who: string | null = null): Promise<T> {
  return google<T>(`https://www.googleapis.com/calendar/v3/calendars/primary/${path}`, who, init);
}

export type Meeting = {
  id: string;
  title: string;
  // ISO; an all-day event's start is its day at midnight IST
  start: string;
  end: string;
  allDay: boolean;
  meet: string | null;
  link: string | null;
  people: number;
  // a Google Task with a due day, not a meeting (someone's own calendar)
  task?: boolean;
};

type GEvent = {
  id: string;
  summary?: string;
  status?: string;
  htmlLink?: string;
  hangoutLink?: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  attendees?: { email: string }[];
  conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] };
};

const toMeeting = (e: GEvent): Meeting => ({
  id: e.id,
  title: e.summary || "Busy",
  start: e.start.dateTime ?? `${e.start.date}T00:00:00+05:30`,
  end: e.end.dateTime ?? `${e.end.date}T00:00:00+05:30`,
  allDay: !e.start.dateTime,
  meet: e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? null,
  link: e.htmlLink ?? null,
  people: e.attendees?.length ?? 0,
});

// Every meeting between two moments, in order, repeats unrolled.
// Home asks on every render and every live refresh, and Google takes a few
// hundred milliseconds to answer, so a week's list is held for a minute, in
// Next's shared cache (every server instance reads the same one). A meeting
// made here clears it at once (MEETINGS_TAG, home/actions.ts); one made in
// Google Calendar itself shows within the minute.
export const MEETINGS_TAG = "meetings";
const weekOf = unstable_cache(
  // who: "" for the company's, else the person whose own calendar it is
  async (from: string, to: string, who: string): Promise<Meeting[]> => {
    const q = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: "true", orderBy: "startTime", maxResults: "250" });
    const body = await calendar<{ items?: GEvent[] }>(`events?${q}`, undefined, who || null);
    return (body.items ?? []).filter((e) => e.status !== "cancelled").map(toMeeting);
  },
  ["calendar-week"],
  { revalidate: 60, tags: [MEETINGS_TAG] },
);
export const listMeetings = (from: Date, to: Date, who: string | null = null): Promise<Meeting[]> => weekOf(from.toISOString(), to.toISOString(), who ?? "");

// Someone's own week (Ashmit, 2 Dec 2026: "I have three tasks for tomorrow
// and see one"): every calendar they have ticked in Google Calendar, not just
// the main one, and their Google Tasks with a due day, as Google Calendar
// itself shows them. `reconnect`: their connection was made before it asked
// for these, so only the main calendar could be read; `tasksOff`: Google
// Tasks isn't switched on for the app's Google project.
export type MyWeek = { meetings: Meeting[]; reconnect: boolean; tasksOff: boolean };
type GTask = { id: string; title?: string; due?: string; status?: string; webViewLink?: string };
const myWeekOf = unstable_cache(
  async (from: string, to: string, who: string): Promise<MyWeek> => {
    const q = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: "true", orderBy: "startTime", maxResults: "250" });
    let reconnect = false;
    let tasksOff = false;
    // the calendars they show, else (an older connection) the main one
    const ids = await google<{ items?: { id: string; selected?: boolean; hidden?: boolean }[] }>("https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50", who)
      .then((b) => (b.items ?? []).filter((c) => c.selected !== false && !c.hidden).map((c) => c.id))
      .catch((err) => {
        if (err instanceof GoogleError && err.scope) reconnect = true;
        else throw err;
        return ["primary"];
      });
    const events = await Promise.all(
      (ids.length ? ids : ["primary"]).map((id) =>
        google<{ items?: GEvent[] }>(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?${q}`, who)
          .then((b) => (b.items ?? []).filter((e) => e.status !== "cancelled").map(toMeeting))
          // one calendar that won't answer doesn't hide the rest
          .catch((err) => {
            if (id === "primary" || ids.length === 1) throw err;
            return [] as Meeting[];
          }),
      ),
    );
    // Google Tasks due this week, not yet done: each on its day
    const tasks = await google<{ items?: { id: string }[] }>("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=20", who)
      .then((lists) =>
        Promise.all(
          (lists.items ?? []).map((l) =>
            google<{ items?: GTask[] }>(
              `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(l.id)}/tasks?${new URLSearchParams({ dueMin: from, dueMax: to, showCompleted: "false", showHidden: "false", maxResults: "100" })}`,
              who,
            ).then((b) => b.items ?? []),
          ),
        ),
      )
      .then((all) =>
        all.flat().flatMap((t): Meeting[] => {
          if (!t.due || t.status === "completed") return [];
          const day = t.due.slice(0, 10);
          return [{ id: `task-${t.id}`, title: t.title || "Task", start: `${day}T00:00:00+05:30`, end: `${day}T00:00:00+05:30`, allDay: true, meet: null, link: t.webViewLink ?? null, people: 0, task: true }];
        }),
      )
      .catch((err) => {
        if (err instanceof GoogleError && err.scope) reconnect = true;
        else if (/has not been used|is disabled/i.test(err instanceof Error ? err.message : "")) tasksOff = true;
        return [] as Meeting[];
      });
    // each once: a meeting on two of their calendars shows on both
    const seen = new Set<string>();
    const meetings = [...events.flat(), ...tasks].filter((m) => !seen.has(m.id) && !!seen.add(m.id));
    return { meetings, reconnect, tasksOff };
  },
  ["calendar-my-week"],
  { revalidate: 60, tags: [MEETINGS_TAG] },
);
export const listMyWeek = (from: Date, to: Date, who: string): Promise<MyWeek> => myWeekOf(from.toISOString(), to.toISOString(), who);

// Someone's own calendar, added for them by an admin under Integrations
// (Abhishek, 3 Dec 2026: only those he picks, everyone else sees the
// company's alone). It's shared in Google Calendar with the company's account
// and read through the company's connection, so they never sign in to Google
// from here and Google shows no warning. Meetings only: Tasks can't be shared.
export const SHARED_CALENDAR_PREFIX = "calendar.shared:";
export const sharedCalendarKey = (userId: string) => `${SHARED_CALENDAR_PREFIX}${userId}`;
export async function sharedCalendar(userId: string): Promise<string | null> {
  return (await prisma.appSetting.findUnique({ where: { key: sharedCalendarKey(userId) } }))?.value ?? null;
}
const eventsOf = (id: string, q: URLSearchParams) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?${q}`;
// whether the company's account can read it yet, ie it's been shared
export async function canReadShared(id: string): Promise<boolean> {
  return google(eventsOf(id, new URLSearchParams({ maxResults: "1" })), null).then(
    () => true,
    () => false,
  );
}
const sharedWeekOf = unstable_cache(
  async (from: string, to: string, id: string): Promise<Meeting[]> => {
    const body = await google<{ items?: GEvent[] }>(eventsOf(id, new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: "true", orderBy: "startTime", maxResults: "250" })), null);
    return (body.items ?? []).filter((e) => e.status !== "cancelled").map(toMeeting);
  },
  ["calendar-shared-week"],
  { revalidate: 60, tags: [MEETINGS_TAG] },
);
export const listSharedWeek = (from: Date, to: Date, id: string): Promise<Meeting[]> => sharedWeekOf(from.toISOString(), to.toISOString(), id);

// A meeting on the calendar, with a Meet link, and an invite to each person
export async function createMeeting(input: { title: string; start: Date; end: Date; attendees: string[]; description?: string }): Promise<Meeting> {
  const body = await calendar<GEvent>("events?conferenceDataVersion=1&sendUpdates=all", {
    method: "POST",
    body: JSON.stringify({
      summary: input.title,
      description: input.description || undefined,
      start: { dateTime: input.start.toISOString(), timeZone: "Asia/Kolkata" },
      end: { dateTime: input.end.toISOString(), timeZone: "Asia/Kolkata" },
      attendees: input.attendees.map((email) => ({ email })),
      conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
    }),
  });
  return toMeeting(body);
}
