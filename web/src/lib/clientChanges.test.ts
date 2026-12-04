import { test } from "node:test";
import assert from "node:assert/strict";
import { changeNotes, movesBack, unread } from "./clientChanges.ts";

test("only the comments since it went to the client, each read once", () => {
  const sentAt = new Date("2026-12-04T05:00:00Z");
  const comments = [
    { id: "old", createdAt: "2026-12-03T10:00:00Z" },
    { id: "read", createdAt: "2026-12-04T06:00:00Z" },
    { id: "new", createdAt: "2026-12-04T07:00:00Z" },
  ];
  assert.deepEqual(unread(comments, sentAt, ["read"]).map((c) => c.id), ["new"]);
  assert.deepEqual(unread(comments, sentAt, []).map((c) => c.id), ["read", "new"]);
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
