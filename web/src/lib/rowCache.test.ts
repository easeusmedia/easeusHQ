import { test } from "node:test";
import assert from "node:assert/strict";
import { refresh, stale } from "./rowCache.ts";

test("only new or changed rows are read again; gone ones are dropped", () => {
  const v = (id: string, ver: string) => ({ id, v: ver });
  assert.deepEqual(stale(undefined, [v("a", "1"), v("b", "1")]), ["a", "b"]);
  const first = refresh(undefined, [v("a", "1"), v("b", "1")], new Map([["a", "A1"], ["b", "B1"]]));
  assert.deepEqual(stale(first, [v("a", "1"), v("b", "1")]), []);
  assert.deepEqual(stale(first, [v("a", "2"), v("b", "1"), v("c", "1")]), ["a", "c"]);
  const second = refresh(first, [v("a", "2"), v("c", "1")], new Map([["a", "A2"], ["c", "C1"]]));
  assert.deepEqual([...second.rows], [["a", "A2"], ["c", "C1"]]);
  assert.deepEqual(stale(second, [v("a", "2"), v("c", "1")]), []);
  // one gone before it could be read: left out, asked for again next time
  const third = refresh(second, [v("a", "2"), v("d", "1")], new Map());
  assert.deepEqual([...third.rows.keys()], ["a"]);
  assert.deepEqual(stale(third, [v("a", "2"), v("d", "1")]), ["d"]);
});
