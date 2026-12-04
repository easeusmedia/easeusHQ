import { test } from "node:test";
import assert from "node:assert/strict";
import { showsChange } from "./liveScope.ts";

test("a page reloads only for changes it shows", () => {
  const board = "/org/sales/outreach/podcast";
  // a lead moved: the lead boards and mail, not Home or the work
  assert.equal(showsChange(board, "Lead"), true);
  assert.equal(showsChange("/email", "TrackedMail"), true);
  assert.equal(showsChange("/home", "Lead"), false);
  assert.equal(showsChange("/my-tasks", "TrackedMail"), false);
  assert.equal(showsChange("/clients/client-a", "LeadEvent"), false);
  // a task ticked: the work, not a lead board
  assert.equal(showsChange("/home", "Task"), true);
  assert.equal(showsChange("/org/production", "Task"), true);
  assert.equal(showsChange(board, "Task"), false);
  // Sales home: leads; Production's page: the work; the map and the rest: everything
  assert.equal(showsChange("/org/sales", "Lead"), true);
  assert.equal(showsChange("/org/sales", "Task"), false);
  assert.equal(showsChange("/org/production", "Lead"), false);
  assert.equal(showsChange("/org", "Lead"), true);
  assert.equal(showsChange("/org", "Task"), true);
  assert.equal(showsChange("/org/admin-technical", "Lead"), true);
  // shared: everywhere; chat only in chat; unknown: reload
  assert.equal(showsChange(board, "User"), true);
  assert.equal(showsChange("/home", "Notice"), true);
  assert.equal(showsChange("/home", "Message"), false);
  assert.equal(showsChange("/chat", "Message"), true);
  assert.equal(showsChange("/home", undefined), true);
  // a PDF read: only the mail pages show it
  assert.equal(showsChange("/email", "DocView"), true);
  assert.equal(showsChange(board, "DocView"), false);
  assert.equal(showsChange("/org/sales", "TrackedDoc"), false);
});

test("what happens outside the team is batched", async () => {
  const { fromOutside } = await import("./liveScope.ts");
  assert.equal(fromOutside("TrackedMail"), true);
  assert.equal(fromOutside("MailMessage"), true);
  assert.equal(fromOutside("Lead"), false);
  assert.equal(fromOutside(undefined), false);
});
