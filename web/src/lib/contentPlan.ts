import { DELIVERABLE_TYPES } from "./deliverableTypes.ts";

// A client's content blueprint: for each kind of deliverable a project can
// have, how many of it one project makes and when they're worked on and due
// — laid out over a one-week project. A project with a longer or shorter
// deadline gets the same shape stretched or squeezed to fit. Creating a
// project lays its tasks out from this, so nobody writes nine tasks by hand
// for every episode.
//
// Pure (no database, no clock) so the arithmetic is testable on its own.

// the length of project the blueprint is written for
export const PLAN_DAYS = 7;

export type PlanItem = {
  type: string; // one of DELIVERABLE_TYPES
  count: number; // per project; 0 = this client doesn't get it
  startDay: number; // work on them starts this many days in
  endDay: number; // and the last is due this many days in; the rest are spread evenly before it
};

// Where every client starts (in DELIVERABLE_TYPES order), delivered a week
// on from the day the project's made (Abhishek, 19 Oct 2026): made on the
// 1st, the trailer is due the 7th, the long-form edit and its thumbnail the
// 8th, the reels the 8th and 9th. The processed audio goes with the
// long-form, on the 8th (Abhishek, 20 Oct 2026).
export const DEFAULT_PLAN: PlanItem[] = [
  { type: "YouTube Long-Form", count: 1, startDay: 0, endDay: 7 },
  { type: "Reel Trailer", count: 1, startDay: 0, endDay: 6 },
  { type: "Reel", count: 6, startDay: 7, endDay: 8 },
  { type: "Bonus Reel", count: 0, startDay: 7, endDay: 8 },
  { type: "Thumbnails", count: 1, startDay: 0, endDay: 7 },
  { type: "Audio", count: 1, startDay: 0, endDay: 7 },
  // only for a client who lists it in their Deliverables (planFromDeliverables)
  { type: "YouTube Copy", count: 0, startDay: 0, endDay: 7 },
];

const int = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

// The plan in force: what's saved for the client, one row per deliverable
// type, in the usual order — anything missing or malformed falls back to the
// default, so a half-saved or older plan can never break project creation.
// A plan saved before ranges ("first on day N, then every M days") is read
// as the range those dates covered.
export function planFor(saved: unknown): PlanItem[] {
  const rows = Array.isArray(saved) ? (saved as (Partial<PlanItem> & { everyDays?: number })[]) : [];
  return DELIVERABLE_TYPES.map((type) => {
    const d = DEFAULT_PLAN.find((p) => p.type === type)!;
    const s = rows.find((r) => r?.type === type);
    if (!s) return d;
    const count = int(s.count, 0, 30, d.count);
    const startDay = int(s.startDay, 0, 365, d.startDay);
    const legacyEnd =
      s.endDay === undefined && typeof s.everyDays === "number" ? startDay + Math.max(0, count - 1) * s.everyDays : undefined;
    const endDay = Math.max(startDay, int(s.endDay ?? legacyEnd, 0, 365, Math.max(startDay, d.endDay)));
    return { type, count, startDay, endDay };
  });
}

// the "Type of work" a planned task gets, where there's one that fits
export const TYPE_TAG: Record<string, string> = {
  "Reel Trailer": "Trailer",
  Reel: "Reel",
  "Bonus Reel": "Reel",
  Thumbnails: "Thumbnail",
  Audio: "Audio engineering",
};

// what one of them is called on its task: "Thumbnail", not "Thumbnails"
const singular = (type: string) => (type === "Thumbnails" ? "Thumbnail" : type);

// yyyy-mm-dd plus n days, in plain calendar arithmetic
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// days from one yyyy-mm-dd to another
export const daysApart = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

// The tasks one new project gets: for each deliverable type picked for it,
// its count of tasks, each with the day work on it starts and the day it's
// due — the blueprint's week fitted to the project's own start and deadline.
// Several of one kind are due evenly through their range, each one's work
// starting where the one before it was due. Soonest due first.
export function planTasks(
  plan: PlanItem[],
  types: string[],
  projectName: string,
  start: string,
  deadline: string = addDays(start, PLAN_DAYS)
): { title: string; type: string; start: string; due: string }[] {
  const scale = Math.max(1, daysApart(start, deadline)) / PLAN_DAYS;
  return plan
    .filter((p) => types.includes(p.type) && p.count > 0)
    .flatMap((p) => {
      const s = Math.round(p.startDay * scale);
      const e = Math.max(s, Math.round(p.endDay * scale));
      const due = Array.from({ length: p.count }, (_, i) => (p.count === 1 ? e : s + Math.round(((i + 1) * (e - s)) / p.count)));
      return due.map((d, i) => ({
        title: `${singular(p.type)}${p.count > 1 ? ` ${i + 1}` : ""} · ${projectName}`,
        type: p.type,
        start: addDays(start, i === 0 ? s : due[i - 1]),
        due: addDays(start, d),
      }));
    })
    .sort((a, b) => a.due.localeCompare(b.due) || a.start.localeCompare(b.start));
}

// what a deliverable is called inside its project: "Pip Jamison Reel 1",
// "Pip Jamison Trailer"
export const DELIVERABLE_LABEL: Record<string, string> = {
  "YouTube Long-Form": "Long-form",
  "Reel Trailer": "Trailer",
  Reel: "Reel",
  "Bonus Reel": "Bonus reel",
  Thumbnails: "Thumbnail",
  Audio: "Audio",
  "YouTube Copy": "YouTube copy",
};

// A new project's deliverables, one placeholder each, named after the
// project and due by the blueprint: what the project page lists (and the
// client's), each filled in with its link later and every part editable.
// Whatever deliverable is picked appears (Abhishek, 20 Oct 2026): one the
// blueprint has none of gets one, due on its day. A project that is itself
// the one reel ("Reel 12") gives it its own name, not "Reel 12 Reel".
export function planDeliverables(
  plan: PlanItem[],
  types: string[],
  projectName: string,
  start: string,
  deadline?: string
): { name: string; type: string; due: string }[] {
  const picked = plan.map((p) => (types.includes(p.type) && p.count === 0 ? { ...p, count: 1 } : p));
  const counts = Object.fromEntries(picked.map((p) => [p.type, p.count]));
  const seen: Record<string, number> = {};
  return planTasks(picked, types, projectName, start, deadline).map((t) => {
    const n = (seen[t.type] = (seen[t.type] ?? 0) + 1);
    const label = DELIVERABLE_LABEL[t.type] ?? t.type;
    const itself = counts[t.type] === 1 && new RegExp(`\\b${label}\\s*#?\\d`, "i").test(projectName);
    return { name: itself ? projectName : `${projectName} ${label}${counts[t.type] > 1 ? ` ${n}` : ""}`, type: t.type, due: t.due };
  });
}

// What a new project gets follows the client's own Deliverables list
// (Abhishek, 27 Nov 2026: whatever is in their deliverables is always on a
// new project): a kind of file listed there gets the number its line gives
// for a project or an episode ("1 per project", "6 per podcast episode":
// Abhishek, 2 Dec 2026, when a client's one reel came out as six), else its
// blueprint's, else one; a kind not listed gets none. A number for anything
// else ("2 per month", "2 per cycle") says nothing about a project. Services
// (SEO, channel management, analytics) make no file. A client with no list,
// or none of its kinds in it, keeps the plan.
const LISTED: [RegExp, string][] = [
  [/trailer/i, "Reel Trailer"],
  [/bonus/i, "Bonus Reel"],
  [/long[- ]?form|full[- ]?length|episode/i, "YouTube Long-Form"],
  [/thumbnail/i, "Thumbnails"],
  [/\baudio\b|spotify/i, "Audio"],
  [/\bcopy\b|description/i, "YouTube Copy"],
  [/\breels?\b|short[- ]?form|clips?\b/i, "Reel"],
];
const PER_PROJECT = /\b(\d{1,2})\b[^\d]*?\bper\s+(?:podcast\s+)?(?:project|episode|video)\b/i;
export function planFromDeliverables(plan: PlanItem[], listed: { name: string; detail: string | null }[]): PlanItem[] {
  const found = new Map<string, number>();
  for (const d of listed) {
    const type = LISTED.find(([re]) => re.test(d.name))?.[1];
    if (!type || found.has(type)) continue;
    found.set(type, Number(PER_PROJECT.exec(d.detail ?? "")?.[1] ?? PER_PROJECT.exec(d.name)?.[1] ?? 0));
  }
  if (!found.size) return plan;
  return plan.map((p) => ({ ...p, count: found.has(p.type) ? Math.min(30, found.get(p.type) || p.count || 1) : 0 }));
}
