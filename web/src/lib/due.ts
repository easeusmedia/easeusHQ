import type { TaskStatus } from "./workflow";
import { graceCutoff } from "./overdue.ts";

// What a due date means: the editor's deadline. The day the work has to
// *reach the client* — not the day the client signs it off.
//
// It used to be judged against delivery, so a cut the editor finished on
// time turned red while it sat with the client for a day or two waiting on
// their approval. The client's review time was being counted against the
// editor. Now the deadline is met the moment the task first reaches the
// client, and nothing that happens afterwards (the client asking for
// changes included) reopens it.
//
// Since 4 Dec 2026 (Abhishek) it's met when the person first hands it over:
// sent to us for approval, as their performance score already counts it, or
// straight to the client. Waiting on our own review no longer turns their
// card red or locks it. Going straight to final export or delivery
// (internal work that never goes to the client at all) counts too, or that
// work could never be anything but late. handedOffAt keeps the moment.

export const REACHED_CLIENT: TaskStatus[] = ["sent_for_client_approval", "final_export_ready", "delivered_and_uploaded"];

export function reachesClient(status: TaskStatus): boolean {
  return REACHED_CLIENT.includes(status);
}
// handed over by its person: to our review, or on to the client
const HANDED_OVER: TaskStatus[] = ["sent_for_approval", ...REACHED_CLIENT];

// What to store when a task moves. The first arrival is recorded and then
// never moves again — a client revision sends the task back through editing,
// but the editor already met their deadline the first time.
export function handedOffStamp(current: Date | null, to: TaskStatus, now: Date = new Date()): Date | null {
  if (current) return current;
  return HANDED_OVER.includes(to) ? now : null;
}

export type DueState =
  | "upcoming" // still to come
  | "today" // due today, not there yet
  | "overdue" // the day has passed and it still hasn't reached the client
  | "met" // reached the client on or before the day
  | "late"; // reached the client, but after the day

// the calendar day in India (fixed +5:30, no DST there)
const day = (d: Date | string) => new Date(new Date(d).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
// the same, for pages that lay dates out by day (the content calendar)
export const indiaDay = day;

// A due date is a day in India, not a moment, so everything compares days.
export function dueState(
  dueDate: Date | string | null,
  handedOffAt: Date | string | null,
  now: Date = new Date(),
  // when it was made: in its 3 PM grace a passed date is still today's (lib/overdue graceCutoff)
  createdAt: Date | string | null = null
): DueState | null {
  if (!dueDate) return null;
  const due = day(dueDate);
  if (handedOffAt) return day(handedOffAt) <= due ? "met" : "late";
  const today = day(now);
  if (today > due) return createdAt && new Date(createdAt) >= graceCutoff(now) ? "today" : "overdue";
  return today === due ? "today" : "upcoming";
}

// Whole days past the due day that it reached the client — 0 when on time.
// Finished after its date, and past a new task's grace (lib/overdue
// graceCutoff): a task made yesterday or today and finished by 3 PM (IST) the
// day after it was made isn't late, whatever its date said (Abhishek, 21 Nov
// 2026: the same rule that keeps it from being locked)
export function finishedLate(dueDate: Date | string, finishedAt: Date | string, createdAt: Date | string): boolean {
  return day(finishedAt) > day(dueDate) && new Date(createdAt) < graceCutoff(new Date(finishedAt));
}

export function daysLate(dueDate: Date | string, handedOffAt: Date | string): number {
  const diff = (Date.parse(day(handedOffAt)) - Date.parse(day(dueDate))) / 86_400_000;
  return Math.max(0, Math.round(diff));
}

// When a task arrived here already past the client — imported from Notion at
// that stage — nobody saw it get there, so its handoff is recorded as the
// moment it was created, and treated as unknown rather than as a date to be
// judged by. Stamping the import time and scoring it would call every task
// that came over from Notion late, and drag down the on-time rate of editors
// who had in fact delivered on time.
export function handoffUnknown(createdAt: Date | string, handedOffAt: Date | string | null): boolean {
  if (!handedOffAt) return false;
  return new Date(handedOffAt).getTime() - new Date(createdAt).getTime() < 1000;
}
