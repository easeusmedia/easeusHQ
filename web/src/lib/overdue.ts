// Who hears when a task goes past its completion date, by the strike it's
// on (how many times it has gone past a date) and the level of whoever it's
// on. Agreed with Abhishek, 1 Oct 2026:
//
//   Level 3's task   strikes 1 and 2: them and their department's Level 2;
//                    strike 3 on: Level 1 as well
//   Level 2's task   strike 1: them; strike 2 on: Level 1 as well
//   Level 1's task   them
export function overdueAudience(strike: number, level: string): { leads: boolean; levelOne: boolean } {
  if (level === "employee") return { leads: true, levelOne: strike >= 3 };
  if (level === "core") return { leads: false, levelOne: strike >= 2 };
  return { leads: false, levelOne: false };
}

// A new task's grace (Abhishek, 5 Nov 2026): it isn't locked or counted
// late until 3 PM (IST) the day after it was made. Tasks made before the
// moment this gives are past it: today's midnight from 3 PM on, and
// yesterday's before then.
export function graceCutoff(now: Date): Date {
  const midnight = midnightOf(now);
  return new Date(now.getTime() - midnight >= 15 * 3_600_000 ? midnight : midnight - 86_400_000);
}

// The day a task's date reads as on Home and My tasks (Abhishek, 4 Dec
// 2026: "I created them yesterday and it says late"). In its grace a passed
// date isn't late yet: it's due by 3 PM today when made yesterday (by3pm),
// tomorrow when made today. Otherwise its own day.
export function graceDue(due: string | null, createdAt: Date | string | null | undefined, now: Date = new Date()): { due: string | null; by3pm: boolean } {
  const midnight = midnightOf(now);
  const day = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);
  if (!due || !createdAt || due >= day(midnight) || new Date(createdAt) < graceCutoff(now)) return { due, by3pm: false };
  return new Date(createdAt).getTime() < midnight ? { due: day(midnight), by3pm: true } : { due: day(midnight + 86_400_000), by3pm: false };
}

// when the day began in India
function midnightOf(now: Date): number {
  const IST = 5.5 * 3_600_000;
  return Math.floor((now.getTime() + IST) / 86_400_000) * 86_400_000 - IST;
}

// When a tick counts as done (Abhishek, 1 Dec 2026): a task made yesterday,
// its date passed and still in that grace, was done yesterday and only
// ticked late, so it's the last moment of that day. Any other tick, now.
export function tickedAt(task: { createdAt: Date; dueDate: Date | null }, now: Date = new Date()): Date {
  const midnight = new Date(midnightOf(now));
  const inGrace = !!task.dueDate && task.dueDate < midnight && task.createdAt < midnight && task.createdAt >= graceCutoff(now);
  return inGrace ? new Date(midnight.getTime() - 1) : now;
}

// "1st", "2nd", "3rd", "4th"
export const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;

// The overdue notice, in the app's voice: clear about what's late and what
// to do next, firm as it repeats, and always courteous. To whoever's
// responsible, an ask; to everyone else, what happened and how to help.
export function overdueText({ title, due, strike, owner, toOwner }: { title: string; due: string | null; strike: number; owner: string | null; toOwner: boolean }) {
  const was = `was due${due ? ` on ${due}` : ""} and isn't finished yet.`;
  if (toOwner) {
    const push = strike === 1 ? "" : strike === 2 ? " This is the second time it has slipped, so please make it a priority." : ` It has now slipped ${strike} times, so please treat it as urgent.`;
    return `"${title}" ${was} Please set a new due date and add a short reason.${push}`;
  }
  const name = owner?.split(" ")[0];
  const slipped = strike === 1 ? "" : ` It has slipped ${strike === 2 ? "twice" : `${strike} times`}.`;
  return `${name ? `${name}'s task` : "A task"} "${title}" ${was}${slipped} Please check in${name ? ` with ${name}` : ""} and help get it back on track.`;
}
