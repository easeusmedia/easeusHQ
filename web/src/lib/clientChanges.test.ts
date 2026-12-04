import { test } from "node:test";
import assert from "node:assert/strict";
import { changeNotes, movesBack, openChanges, revisedTitle, unread } from "./clientChanges.ts";

test("the newest cut's open comments since it first reached the client, each read once", () => {
  const since = new Date("2026-12-03T14:00:00Z");
  const c = (id: string, createdAt: string, more: { latest?: boolean; completedAt?: string | null } = {}) => ({ id, createdAt, latest: true, completedAt: null, ...more });
  const comments = [
    c("review", "2026-12-03T10:00:00Z"), // our own review, before the client
    c("old cut", "2026-12-03T16:00:00Z", { latest: false }),
    c("done", "2026-12-03T16:05:00Z", { completedAt: "2026-12-04T05:00:00Z" }),
    c("read", "2026-12-03T16:10:00Z"),
    c("new", "2026-12-03T16:15:00Z"),
  ];
  const open = openChanges(comments, since);
  assert.deepEqual(open.map((x) => x.id), ["read", "new"]);
  assert.deepEqual(unread(open, ["read"]).map((x) => x.id), ["new"]);
});

test("back to Revision requested on a change, or when Claude can't tell", () => {
  assert.equal(movesBack({ changes: true, understood: true }), true);
  assert.equal(movesBack({ changes: false, understood: false }), true);
  assert.equal(movesBack({ changes: false, understood: true }), false);
});

test("the notes are the comments, as written, with who left them", () => {
  assert.equal(
    changeNotes([
      { text: "Make the logo bigger", byClient: true, by: "Client A" },
      { text: "Noted", byClient: false, by: "Editor B" },
    ]),
    "Client: Make the logo bigger\nEditor B: Noted",
  );
});

test("a revision's name counts up", () => {
  assert.equal(revisedTitle("Trailer A"), "Trailer A Revised");
  assert.equal(revisedTitle("Trailer A Revised"), "Trailer A Revised 2");
  assert.equal(revisedTitle("Trailer A Revised 2"), "Trailer A Revised 3");
});
