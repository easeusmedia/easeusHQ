import { test } from "node:test";
import assert from "node:assert/strict";
import { daysLate, finishedLate, dueState, handedOffStamp, handoffUnknown, reachesClient } from "./due.ts";

// 26 September, the way a due date is stored: midnight UTC on the day
const DUE = new Date("2026-09-26");
// a moment on a given IST day, at 3pm India time
const ist = (day: string) => new Date(`${day}T09:30:00Z`);

test("before the day, on the day, after it — while it hasn't reached the client", () => {
  assert.equal(dueState(DUE, null, ist("2026-09-24")), "upcoming");
  assert.equal(dueState(DUE, null, ist("2026-09-26")), "today");
  assert.equal(dueState(DUE, null, ist("2026-09-27")), "overdue");
  // made the evening of the day: in its grace until 3 PM the next day
  const made = new Date("2026-09-26T13:30:00Z");
  assert.equal(dueState(DUE, null, new Date("2026-09-27T05:30:00Z"), made), "today");
  assert.equal(dueState(DUE, null, new Date("2026-09-27T10:00:00Z"), made), "overdue");
});

test("once it's reached the client, the deadline is met — whatever happens next", () => {
  // the whole point: sitting with the client past the due date is not the
  // editor being late
  assert.equal(dueState(DUE, ist("2026-09-25"), ist("2026-10-02")), "met");
  assert.equal(dueState(DUE, ist("2026-09-26"), ist("2026-10-02")), "met"); // on the day counts
  assert.equal(dueState(DUE, ist("2026-09-28"), ist("2026-10-02")), "late");
  assert.equal(daysLate(DUE, ist("2026-09-28")), 2);
  assert.equal(daysLate(DUE, ist("2026-09-25")), 0);
});

test("the day is India's, not the server's", () => {
  // 20:00 UTC on the 26th is 01:30 on the 27th in India — a day late there
  assert.equal(dueState(DUE, new Date("2026-09-26T20:00:00Z")), "late");
  // and 22:00 UTC on the 25th is 03:30 on the 26th — on time
  assert.equal(dueState(DUE, new Date("2026-09-25T22:00:00Z")), "met");
  // "today" follows India too: 19:00 UTC on the 25th is already the 26th
  assert.equal(dueState(DUE, null, new Date("2026-09-25T19:00:00Z")), "today");
});

test("no due date, nothing to judge", () => {
  assert.equal(dueState(null, null), null);
  assert.equal(dueState(null, ist("2026-09-25")), null);
});

test("the first arrival at the client is what's recorded", () => {
  const now = ist("2026-09-25");
  assert.equal(handedOffStamp(null, "sent_for_client_approval", now), now);
  // internal work that skips the client entirely still hands off
  assert.equal(handedOffStamp(null, "final_export_ready", now), now);
  assert.equal(handedOffStamp(null, "delivered_and_uploaded", now), now);
});

test("sent to us for approval is handed over; before that, nothing is", () => {
  const now = ist("2026-09-25");
  assert.equal(handedOffStamp(null, "sent_for_approval", now), now);
  assert.equal(reachesClient("sent_for_approval"), false);
  for (const s of ["queued", "editing", "revision_requested"] as const) {
    assert.equal(handedOffStamp(null, s, now), null, s);
    assert.equal(reachesClient(s), false, s);
  }
});

test("a client revision afterwards never moves or clears the record", () => {
  const first = ist("2026-09-25");
  const later = ist("2026-09-30");
  // the client asks for changes: back to revision, then editing, then out again
  assert.equal(handedOffStamp(first, "revision_requested", later), first);
  assert.equal(handedOffStamp(first, "editing", later), first);
  assert.equal(handedOffStamp(first, "sent_for_client_approval", later), first);
  // so a task delivered long after its due date still counts as met
  assert.equal(dueState(DUE, handedOffStamp(first, "delivered_and_uploaded", later)), "met");
});

test("a task that arrived already with the client has an unknown handoff, not a late one", () => {
  const created = new Date("2026-09-26T02:13:00Z");
  // imported at "Sent for client approval": stamped with its own creation
  assert.equal(handoffUnknown(created, created), true);
  // moved to the client here, a day later: that's a real, judgeable moment
  assert.equal(handoffUnknown(created, new Date("2026-09-27T10:00:00Z")), false);
  assert.equal(handoffUnknown(created, null), false);
});

test("a new task finished by 3 PM the day after it was made isn't late", () => {
  const made = "2026-11-20T05:24:00Z"; // 20 Nov, 10:54 IST
  assert.equal(finishedLate("2026-11-20", "2026-11-21T06:49:00Z", made), false); // 21 Nov, 12:19 IST
  assert.equal(finishedLate("2026-11-20", "2026-11-21T09:45:00Z", made), true); // 21 Nov, 3:15 PM IST
  assert.equal(finishedLate("2026-11-20", "2026-11-21T06:49:00Z", "2026-11-18T05:00:00Z"), true); // an older task has no grace
  assert.equal(finishedLate("2026-11-22", "2026-11-21T06:49:00Z", "2026-11-18T05:00:00Z"), false);
});
