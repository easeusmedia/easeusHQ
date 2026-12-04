import { test } from "node:test";
import assert from "node:assert/strict";
import { graceCutoff, graceDue, ordinal, overdueAudience, overdueText, tickedAt } from "./overdue.ts";

test("Level 3: their Level 2 hears every time; Level 1 from the third", () => {
  assert.deepEqual(overdueAudience(1, "employee"), { leads: true, levelOne: false });
  assert.deepEqual(overdueAudience(2, "employee"), { leads: true, levelOne: false });
  assert.deepEqual(overdueAudience(3, "employee"), { leads: true, levelOne: true });
});

test("Level 2: only them the first time; Level 1 from the second", () => {
  assert.deepEqual(overdueAudience(1, "core"), { leads: false, levelOne: false });
  assert.deepEqual(overdueAudience(2, "core"), { leads: false, levelOne: true });
  assert.deepEqual(overdueAudience(5, "admin"), { leads: false, levelOne: false });
});

test("ordinals", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
});

test("overdue notices: clear, firmer as they repeat, always courteous", () => {
  const owner = (strike: number) => overdueText({ title: "Golden Pill", due: "29 Sep", strike, owner: "Narendra Mehta", toOwner: true });
  const lead = (strike: number) => overdueText({ title: "Golden Pill", due: "29 Sep", strike, owner: "Narendra Mehta", toOwner: false });
  assert.equal(owner(1), '"Golden Pill" was due on 29 Sep and isn\'t finished yet. Please set a new due date and add a short reason.');
  assert.match(owner(2), /second time it has slipped, so please make it a priority\.$/);
  assert.match(owner(3), /slipped 3 times, so please treat it as urgent\.$/);
  assert.equal(lead(1), 'Narendra\'s task "Golden Pill" was due on 29 Sep and isn\'t finished yet. Please check in with Narendra and help get it back on track.');
  assert.match(lead(2), /It has slipped twice\. Please check in/);
  assert.equal(overdueText({ title: "X", due: null, strike: 1, owner: null, toOwner: false }), 'A task "X" was due and isn\'t finished yet. Please check in and help get it back on track.');
});


test("a new task's grace lasts until 3 PM (IST) the day after it was made", () => {
  // 5 Nov, 2:59 PM IST: a task made on 4 Nov is still in its grace (made since 4 Nov midnight)
  assert.equal(graceCutoff(new Date("2026-11-05T09:29:00Z")).toISOString(), "2026-11-03T18:30:00.000Z");
  // 5 Nov, 3 PM IST: it's past it (made before 5 Nov midnight)
  assert.equal(graceCutoff(new Date("2026-11-05T09:30:00Z")).toISOString(), "2026-11-04T18:30:00.000Z");
  // 5 Nov, 1 AM IST (4 Nov in UTC): yesterday's midnight in India
  assert.equal(graceCutoff(new Date("2026-11-04T19:30:00Z")).toISOString(), "2026-11-03T18:30:00.000Z");
});

test("a tick in that grace counts as done the day before", () => {
  const made = new Date("2026-11-30T23:54:00+05:30");
  const due = new Date("2026-11-30");
  const tick = (at: string, task = { createdAt: made, dueDate: due as Date | null }) => tickedAt(task, new Date(at)).toISOString();
  const eve = new Date("2026-11-30T23:59:59.999+05:30").toISOString();
  assert.equal(tick("2026-12-01T01:11:00+05:30"), eve); // just past midnight
  assert.equal(tick("2026-12-01T14:59:59+05:30"), eve); // up to 3 PM
  // from 3 PM on, or ticked on the day itself: when it was ticked
  for (const at of ["2026-12-01T15:00:00+05:30", "2026-11-30T23:58:00+05:30", "2026-12-02T10:00:00+05:30"]) assert.equal(tick(at), new Date(at).toISOString());
  // not past its date, no date, made today, or made earlier (no grace): when it was ticked
  const at = "2026-12-01T10:00:00+05:30";
  for (const task of [
    { createdAt: made, dueDate: new Date("2026-12-01") },
    { createdAt: made, dueDate: null },
    { createdAt: new Date("2026-12-01T09:00:00+05:30"), dueDate: due },
    { createdAt: new Date("2026-11-29T23:59:00+05:30"), dueDate: due },
  ]) assert.equal(tick(at, task), new Date(at).toISOString());
  // a date before it was made: still the day before the tick, never before it was made
  assert.equal(tick(at, { createdAt: made, dueDate: new Date("2026-11-27") }), eve);
});

test("a passed date in the 3 PM grace reads as due, not late", () => {
  // 4 Dec, 11 AM IST
  const morning = new Date("2026-12-04T05:30:00Z");
  // made yesterday evening, due yesterday: due by 3 PM today
  assert.deepEqual(graceDue("2026-12-03", "2026-12-03T13:52:00Z", morning), { due: "2026-12-04", by3pm: true });
  // made the day before: late, as it says
  assert.deepEqual(graceDue("2026-12-02", "2026-12-02T07:21:00Z", morning), { due: "2026-12-02", by3pm: false });
  // after 3 PM, yesterday's is late too
  assert.deepEqual(graceDue("2026-12-03", "2026-12-03T13:52:00Z", new Date("2026-12-04T10:00:00Z")), { due: "2026-12-03", by3pm: false });
  // made today with a passed date: until 3 PM tomorrow
  assert.deepEqual(graceDue("2026-12-02", "2026-12-04T04:00:00Z", morning), { due: "2026-12-05", by3pm: false });
  // not passed, or no date: as it is
  assert.deepEqual(graceDue("2026-12-04", "2026-12-03T13:52:00Z", morning), { due: "2026-12-04", by3pm: false });
  assert.deepEqual(graceDue(null, "2026-12-03T13:52:00Z", morning), { due: null, by3pm: false });
});
