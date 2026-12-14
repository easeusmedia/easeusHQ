import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PLAN, planDeliverables, planFor, planFromDeliverables, planTasks } from "./contentPlan.ts";
import { typeNamed } from "./deliverableTypes.ts";
import { typeFolder } from "./driveNames.ts";

test("delivered a week on: made on the 1st, the trailer the 7th, the long-form the 8th, the reels the 8th and 9th", () => {
  const tasks = planTasks(DEFAULT_PLAN, ["YouTube Long-Form", "Reel Trailer", "Reel"], "Podcast 30", "2026-10-01");
  assert.equal(tasks.find((t) => t.type === "Reel Trailer")!.due, "2026-10-07");
  assert.equal(tasks.find((t) => t.type === "YouTube Long-Form")!.due, "2026-10-08");
  const reels = tasks.filter((t) => t.type === "Reel");
  assert.equal(reels.length, 6);
  assert.deepEqual([...new Set(reels.map((r) => r.due))], ["2026-10-08", "2026-10-09"]);
  assert.equal(reels[0].title, "Reel 1 · Podcast 30");
});

test("a longer deadline stretches the same shape", () => {
  const tasks = planTasks(DEFAULT_PLAN, ["Reel Trailer", "Reel"], "X", "2026-10-01", "2026-10-15"); // two weeks
  assert.equal(tasks.find((t) => t.type === "Reel Trailer")!.due, "2026-10-13");
  assert.equal(tasks.filter((t) => t.type === "Reel").at(-1)!.due, "2026-10-17");
});

test("a project's deliverables are named after it, one each", () => {
  const d = planDeliverables(DEFAULT_PLAN, ["Reel Trailer", "Reel", "YouTube Long-Form"], "Pip Jamison", "2026-10-01");
  assert.deepEqual(
    d.map((x) => x.name),
    ["Pip Jamison Trailer", "Pip Jamison Long-form", "Pip Jamison Reel 1", "Pip Jamison Reel 2", "Pip Jamison Reel 3", "Pip Jamison Reel 4", "Pip Jamison Reel 5", "Pip Jamison Reel 6"]
  );
  assert.equal(d[0].due, "2026-10-07");
});

test("a type the project doesn't have, or the client doesn't get, plans nothing", () => {
  const plan = planFor([{ type: "Reel", count: 0 }]);
  assert.deepEqual(planTasks(plan, ["Reel"], "X", "2026-09-28"), []);
  assert.deepEqual(planTasks(plan, [], "X", "2026-09-28"), []);
});

test("a saved plan is cleaned up, and an older one read as ranges", () => {
  const plan = planFor([{ type: "Reel", count: 99, startDay: -4, endDay: -9 }, { type: "Nonsense", count: 3 }, null]);
  assert.equal(plan.length, 7); // one row per type, YouTube Copy included
  assert.deepEqual(plan.find((p) => p.type === "Reel"), { type: "Reel", count: 30, startDay: 0, endDay: 0 });
  assert.deepEqual(planFor(undefined), DEFAULT_PLAN);
  // "6 reels, first on day 5, then every 2 days" was days 5 to 15
  assert.deepEqual(planFor([{ type: "Reel", count: 6, startDay: 5, everyDays: 2 }]).find((p) => p.type === "Reel"), {
    type: "Reel",
    count: 6,
    startDay: 5,
    endDay: 15,
  });
});

test("every picked deliverable is a placeholder: the audio with the long-form, a bonus reel the blueprint has none of on its day", () => {
  const d = planDeliverables(DEFAULT_PLAN, ["YouTube Long-Form", "Audio", "Bonus Reel"], "Pip Jamison", "2026-10-01");
  assert.deepEqual(
    d.map((x) => [x.name, x.due]),
    [
      ["Pip Jamison Long-form", "2026-10-08"],
      ["Pip Jamison Audio", "2026-10-08"],
      ["Pip Jamison Bonus reel", "2026-10-09"],
    ]
  );
});

test("a new project gets what the client's Deliverables list has, and nothing it doesn't", () => {
  const listed = [
    { name: "Trailers", detail: "1 per episode" },
    { name: "Short-form clips", detail: "6 per podcast episode" },
    { name: "SEO optimisation", detail: "For all episodes" },
    { name: "Thumbnails", detail: "Custom thumbnails for all content" },
    { name: "Channel management & distribution", detail: "YouTube, TikTok, Instagram" },
    { name: "Podcast episodes", detail: "2 long-form episodes per cycle" },
    { name: "YouTube Copy", detail: null },
  ];
  const plan = planFromDeliverables(DEFAULT_PLAN, listed);
  const counts = Object.fromEntries(plan.map((p) => [p.type, p.count]));
  assert.deepEqual(counts, { "YouTube Long-Form": 1, "Reel Trailer": 1, Reel: 6, "Bonus Reel": 0, Thumbnails: 1, Audio: 0, "YouTube Copy": 1 });
  const names = planDeliverables(plan, plan.filter((p) => p.count > 0).map((p) => p.type), "abcd", "2026-11-27").map((d) => d.name);
  assert.ok(names.includes("abcd YouTube copy"));
  assert.ok(!names.some((n) => /audio/i.test(n)));
  // no list: the plan as it was
  assert.deepEqual(planFromDeliverables(DEFAULT_PLAN, []), DEFAULT_PLAN);
});

test("the number in the client's list is how many a project gets", () => {
  const files = (listed: { name: string; detail: string | null }[], project: string) => {
    const plan = planFromDeliverables(DEFAULT_PLAN, listed);
    return planDeliverables(plan, plan.filter((p) => p.count > 0).map((p) => p.type), project, "2026-12-02").map((d) => d.name).sort();
  };
  // one reel and one thumbnail: not the blueprint's six, and the reel is the project itself
  assert.deepEqual(files([{ name: "Reels", detail: "1 per project" }, { name: "Thumbnails", detail: "1 per project" }], "[Home] Reel 12"), ["[Home] Reel 12", "[Home] Reel 12 Thumbnail"]);
  // written in the name instead, and any other number
  assert.deepEqual(files([{ name: "1 reel per video", detail: null }], "Reel 12 - Sunscreen"), ["Reel 12 - Sunscreen"]);
  assert.equal(files([{ name: "Short-form clips", detail: "3 per episode" }], "X").length, 3);
  // a reel in a project that isn't one says what it is
  assert.deepEqual(files([{ name: "Reels", detail: "1 per project" }], "Jane Doe"), ["Jane Doe Reel"]);
});

test("a number that isn't for a project leaves the blueprint's", () => {
  const counts = (listed: { name: string; detail: string | null }[]) => Object.fromEntries(planFromDeliverables(DEFAULT_PLAN, listed).map((p) => [p.type, p.count]));
  for (const detail of ["2 per month", "2 long-form episodes per cycle (3 guest + 1 solo per batch)", "For all content", "", null]) assert.equal(counts([{ name: "Long-form episodes", detail }])["YouTube Long-Form"], 1, String(detail));
  assert.equal(counts([{ name: "Reels", detail: "12 per month" }]).Reel, 6);
  // a kind the blueprint has none of still gets one
  assert.equal(counts([{ name: "Bonus reels", detail: "4 per month" }])["Bonus Reel"], 1);
  assert.equal(counts([{ name: "Bonus reels", detail: "2 per episode" }])["Bonus Reel"], 2);
});

test("a file's type is the one its name says", () => {
  assert.equal(typeNamed("Jane's Solo (End of Year) YouTube Copy"), "YouTube Copy");
  assert.equal(typeNamed("YT Copy"), "YouTube Copy");
  assert.equal(typeNamed("Jane Doe Long-form description"), "YouTube Copy");
  assert.equal(typeNamed("Jane Doe Long-form Thumbnail"), "Thumbnails");
  assert.equal(typeNamed("Jane Doe Long-form"), "YouTube Long-Form");
  assert.equal(typeNamed("Jane Doe Full Length"), "YouTube Long-Form");
  assert.equal(typeNamed("Jane Doe Trailer"), "Reel Trailer");
  assert.equal(typeNamed("Jane Doe Bonus Reel 1"), "Bonus Reel");
  assert.equal(typeNamed("Podcast Episode 4 Reel-3"), "Reel");
  assert.equal(typeNamed("Audio File"), "Audio");
  // and so goes in the Copy folder, never the Full Length beside it
  assert.deepEqual(typeFolder(typeNamed("Jane Doe YouTube Copy"), [{ name: "Full Length" }]), { make: "Copy" });
  // nothing said: Other, never the long-form
  assert.equal(typeNamed("Jane Doe"), "Misc.");
  assert.equal(typeNamed(""), "Misc.");
});
