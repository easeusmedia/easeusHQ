import { test } from "node:test";
import assert from "node:assert/strict";
import { billingReminders, type ReminderClient } from "./billingReminders.ts";

const at = (day: string) => new Date(`${day}T06:00:00Z`);
// a finished project, done on `day`; open: still being made
const done = (id: string, day: string, invoiceStatus: string | null = null) => ({ id, status: "completed", completedAt: at(day), createdAt: at(day), invoiceBatch: null, invoiceStatus });
const open = (id: string, made: string) => ({ id, status: "in_progress", completedAt: null, createdAt: at(made), invoiceBatch: null, invoiceStatus: null });

const batchClient = (projects: ReminderClient["projects"]): ReminderClient => ({
  id: "c1",
  name: "Podcast Co",
  slug: "podcast-co",
  billingCadence: "milestone",
  billingDayOfMonth: null,
  billingMilestoneCount: 4,
  billingSizes: null,
  lastInvoiceAt: null,
  projects,
});

const monthlyClient = (day: number, extra: Partial<ReminderClient> = {}): ReminderClient => ({
  id: "c2",
  name: "Monthly Co",
  slug: "monthly-co",
  billingCadence: "monthly_date",
  billingDayOfMonth: day,
  billingMilestoneCount: null,
  billingSizes: null,
  lastInvoiceAt: null,
  projects: [],
  ...extra,
});

const batch1 = [done("a", "2026-11-01"), done("b", "2026-11-05"), done("c", "2026-11-10"), done("d", "2026-11-14")];
const batch2 = [done("e", "2026-11-18"), done("f", "2026-11-21"), done("g", "2026-11-25")];

test("nothing while a batch is still being made, even with an earlier batch done", () => {
  // batch 2 has three done and the fourth being made: batch 1 was billed
  assert.deepEqual(billingReminders([batchClient([...batch1, ...batch2, open("h", "2026-11-26")])], "2026-12-02"), []);
});

test("a batch whose last video is done is ready to bill", () => {
  const r = billingReminders([batchClient([...batch1, ...batch2, done("h", "2026-12-01")])], "2026-12-02");
  assert.deepEqual(r, [{ key: "mc1:batch-2", text: "Podcast Co: Batch 2 is done, ready to bill", href: "/clients/podcast-co", clientId: "c1", task: "Send the Batch 2 invoice to Podcast Co" }]);
});

test("it stays while the next batch has only just been started", () => {
  const r = billingReminders([batchClient([...batch1, ...batch2, done("h", "2026-12-01"), open("i", "2026-12-02")])], "2026-12-02");
  assert.equal(r.length, 1);
  assert.match(r[0].text, /Batch 2 is done/);
});

test("not once the next batch has finished work in it", () => {
  assert.deepEqual(billingReminders([batchClient([...batch1, ...batch2, done("h", "2026-12-01"), done("i", "2026-12-02")])], "2026-12-03"), []);
});

test("not once the batch is marked invoiced", () => {
  assert.deepEqual(billingReminders([batchClient([...batch1, ...batch2, done("h", "2026-12-01", "unpaid")])], "2026-12-02"), []);
});

test("not for a batch finished more than a month ago", () => {
  assert.deepEqual(billingReminders([batchClient(batch1)], "2026-12-20"), []);
});

test("a monthly bill is mentioned two days before its day, then is due", () => {
  assert.deepEqual(billingReminders([monthlyClient(24)], "2026-12-21"), []);
  assert.equal(billingReminders([monthlyClient(24)], "2026-12-22")[0].text, "Monthly Co bills on 24 Dec");
  assert.equal(billingReminders([monthlyClient(24)], "2026-12-24")[0].text, "Monthly Co is due its bill (24 Dec)");
  assert.equal(billingReminders([monthlyClient(24)], "2026-12-30")[0].key, "bc2:2026-12");
  assert.equal(billingReminders([monthlyClient(24)], "2026-12-30")[0].task, "Send the December invoice to Monthly Co");
});

test("a monthly bill already made this month isn't asked for", () => {
  assert.deepEqual(billingReminders([monthlyClient(24, { lastInvoiceAt: at("2026-12-23") })], "2026-12-24"), []);
  assert.equal(billingReminders([monthlyClient(24, { lastInvoiceAt: at("2026-11-24") })], "2026-12-24").length, 1);
});

test("a monthly bill whose projects are marked invoiced isn't asked for", () => {
  const projects = [done("x", "2026-12-10", "paid")];
  assert.deepEqual(billingReminders([monthlyClient(24, { projects })], "2026-12-24"), []);
});

test("a billing day of 28 or later is the month's last day", () => {
  assert.equal(billingReminders([monthlyClient(31)], "2027-02-26")[0].text, "Monthly Co bills on 28 Feb");
});
