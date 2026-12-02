import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNoticeState, readNoticeState, withDecision, type LinkedTask } from "./noticeState.ts";

const n = (key: string, tone = "neutral"): { key: string; tone: string; text: string; remark?: string | null } => ({ key, tone, text: key });
const none = new Map<string, LinkedTask>();

test("a notice with no decision shows as it is", () => {
  assert.deepEqual(applyNoticeState([n("a")], {}, none, "2026-12-02").shown, [n("a")]);
});

test("done takes it off", () => {
  assert.deepEqual(applyNoticeState([n("a"), n("b")], { a: { done: true, at: "2026-12-01" } }, none, "2026-12-02").shown, [n("b")]);
});

test("later hides it until its day, then it's back and new", () => {
  const state = { a: { later: "2026-12-04", at: "2026-12-02" } };
  assert.deepEqual(applyNoticeState([n("a")], state, none, "2026-12-03").shown, []);
  const r = applyNoticeState([n("a")], state, none, "2026-12-04");
  assert.deepEqual(r.shown, [{ ...n("a"), fresh: true }]);
  assert.deepEqual(r.back, ["a"]);
});

test("a task shows who has it, turns red once late, and goes once done", () => {
  const state = { a: { task: "t1", at: "2026-12-02" } };
  const open = new Map([["t1", { done: false, due: "2026-12-05", who: "Jyotsna" }]]);
  assert.deepEqual(applyNoticeState([n("a", "amber")], state, open, "2026-12-03").shown[0].task, { who: "Jyotsna", due: "2026-12-05", late: false });
  const late = applyNoticeState([n("a", "amber")], state, open, "2026-12-06").shown[0];
  assert.equal(late.tone, "rose");
  assert.equal(late.task?.late, true);
  const done = new Map([["t1", { done: true, due: "2026-12-05", who: "Jyotsna" }]]);
  assert.deepEqual(applyNoticeState([n("a")], state, done, "2026-12-03").shown, []);
});

test("a task that's gone leaves the notice as it was", () => {
  assert.deepEqual(applyNoticeState([n("a")], { a: { task: "gone", at: "2026-12-02" } }, none, "2026-12-03").shown, [n("a")]);
});

test("the pressing ones come first, otherwise in order", () => {
  const shown = applyNoticeState([n("news", "accent"), n("due", "amber"), n("note"), n("late", "rose")], {}, none, "2026-12-02").shown;
  assert.deepEqual(shown.map((s) => s.key), ["late", "due", "news", "note"]);
});

test("decisions are kept newest first, none older than four months", () => {
  const old = { x: { done: true as const, at: "2026-07-01" } };
  const s = withDecision(old, "a", { later: "2026-12-05" }, "2026-12-02");
  assert.deepEqual(Object.keys(s), ["a"]);
});

test("a broken saved value reads as no decisions", () => {
  assert.deepEqual(readNoticeState("not json"), {});
  assert.deepEqual(readNoticeState("[1]"), {});
});

test("a remark shows on a notice Home works out, and stays when it's made a task", () => {
  const s1 = withDecision({}, "a", { remark: "Check with the client first" }, "2026-12-02");
  const s2 = withDecision(s1, "a", { task: "t1" }, "2026-12-02");
  assert.equal(s2.a.remark, "Check with the client first");
  const open = new Map([["t1", { done: false, due: null, who: "You" }]]);
  assert.equal(applyNoticeState([n("a")], s2, open, "2026-12-02").shown[0].remark, "Check with the client first");
});

test("a saved notice's own remark wins", () => {
  const shown = applyNoticeState([{ ...n("a"), remark: "its own" }], { a: { remark: "other", at: "2026-12-02" } }, none, "2026-12-02").shown;
  assert.equal(shown[0].remark, "its own");
});
