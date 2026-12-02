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
export const myCalendarKeys = (userId: string) => ({ refreshToken: `calendar.refreshToken:${userId}`, account: `calendar.account:${userId}` });
const keysOf = (who: string | null) => (who ? myCalendarKeys(who) : CALENDAR_SETTINGS);

async function settings(who: string | null) {
  const k = keysOf(who);
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: [k.refreshToken, k.account, DRIVE_SETTINGS.clientId, DRIVE_SETTINGS.clientSecret] } },
  });
  const all = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { refresh: all[k.refreshToken], account: all[k.account], clientId: all[DRIVE_SETTINGS.clientId], clientSecret: all[DRIVE_SETTINGS.clientSecret] };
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

async function calendar<T>(path: string, init?: RequestInit, who: string | null = null): Promise<T> {
  const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await token(who)}`, "Content-Type": "application/json" },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Calendar answered ${res.status}.`);
  return body as T;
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
