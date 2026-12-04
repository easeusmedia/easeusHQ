import { test } from "node:test";
import assert from "node:assert/strict";
import { cardLink, clientChangeAction, dateChangeAction, movedByHand, parseDateChange, parseStageChange, stageChangeAction } from "./stages.ts";

test("a stage change survives a round trip, with or without Notion's mark", () => {
  assert.equal(stageChangeAction("queued", "editing"), "queued → editing");
  assert.equal(stageChangeAction("queued", "editing", true), "queued → editing (from Notion)");
  assert.deepEqual(parseStageChange("queued → editing"), { from: "queued", to: "editing", fromNotion: false, fromFrameio: false });
  assert.deepEqual(parseStageChange(stageChangeAction("editing", "sent_for_approval", true)), {
    from: "editing",
    to: "sent_for_approval",
    fromNotion: true,
    fromFrameio: false,
  });
  // the client's changes, moved by the app from their Frame.io comments
  assert.deepEqual(parseStageChange(clientChangeAction()), { from: "sent_for_client_approval", to: "revision_requested", fromNotion: false, fromFrameio: true });
});

test("anything that isn't a stage change parses as nothing", () => {
  // "created", "deleted", a note — the log holds those too, and reading one
  // as a stage change is what put a blank dot on the board's timeline
  for (const action of ["created", "deleted", "", "→", "note added"]) {
    assert.equal(parseStageChange(action), null);
  }
});

test("only the team's own moves make the board the owner of a stage", () => {
  // the point of the mark: a sync copying Notion's column is not a decision,
  // so it must not stop the next sync from correcting the task
  assert.equal(movedByHand([stageChangeAction("queued", "editing", true)]), false);
  assert.equal(movedByHand(["created", stageChangeAction("queued", "editing", true)]), false);
  assert.equal(movedByHand([]), false);
  // one real move, and this board owns the stage from then on
  assert.equal(movedByHand([stageChangeAction("queued", "editing")]), true);
  assert.equal(
    movedByHand([stageChangeAction("queued", "editing", true), stageChangeAction("editing", "sent_for_approval")]),
    true
  );
});

test("a date change survives a round trip and is never read as a stage move", () => {
  const moved = dateChangeAction("draft", "2026-11-04", "2026-11-06");
  assert.deepEqual(parseDateChange(moved), { kind: "draft", from: "2026-11-04", to: "2026-11-06" });
  assert.deepEqual(parseDateChange(dateChangeAction("delivery", null, "2026-11-12")), { kind: "delivery", from: null, to: "2026-11-12" });
  assert.deepEqual(parseDateChange(dateChangeAction("delivery", "2026-11-12", null)), { kind: "delivery", from: "2026-11-12", to: null });
  assert.equal(parseStageChange(moved), null);
  assert.equal(parseDateChange("editing → sent_for_approval"), null);
});

test("a card's link: its stage's for a video, the one link for anything else", () => {
  const links = { rawLink: "raw", frameioLink: "fio", driveLink: "drive" };
  const video = { workflow: "video", tags: [{ name: "Reel" }], ...links };
  assert.deepEqual(cardLink({ ...video, status: "editing" }), { href: "raw", label: "Raw" });
  assert.deepEqual(cardLink({ ...video, status: "sent_for_approval" }), { href: "fio", label: "Frame.io" });
  const design = { workflow: "design", tags: [{ name: "Thumbnail" }], ...links };
  for (const status of ["queued", "sent_for_approval", "delivered_and_uploaded"] as const) assert.deepEqual(cardLink({ ...design, status }), { href: "drive", label: "Final link" });
  assert.deepEqual(cardLink({ ...design, driveLink: null, status: "sent_for_approval" }), { href: "fio", label: "Review link" });
  assert.deepEqual(cardLink({ ...design, driveLink: null, frameioLink: null, status: "queued" }).href, null);
});
