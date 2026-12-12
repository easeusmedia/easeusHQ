import { test } from "node:test";
import assert from "node:assert/strict";
import { podcastName, emailStarts, stampEmails, facetLabel, leadingFacet, cleanValue, DREAM_156, fillParts, fillText, readEdit, isFilled, leadVars, messageGroups, messagePhases, optionLabel, dayOf, dayPlatform, defaultMessage, markedOn, moveNeedsReason, outreachStats, reachedByDay, reachOutCounts, reachOutDays, readMarks, requestDay, draftKey, keepDay, handleOf, linkName, openerIndex, preparedFor, sequenceTabs, shownDraftKey, stageSections, tracksOutreach, withMark, type Contact, type Marks, type Platform, uniqueSlug, variablesIn, facets, parseAmount, passesFacets, approvalIn, approvalKey, approvalKeys, approvalsMissing, dayLeft, pinnedPages, togglePagePin, needsApprovals, personOpeners, openerOwn, unapprovedLines, unapprovedText, varsFor, dayOff, chosenFor, misfitsOpens, stageVersions, dueReminders, isParts, roleOf, replyCount, replyKeys, REPLY_KEY, replyVars, latestReply, asksWhoReplied, mailOpens, liveEmail, type MailPatch } from "./space.ts";

const order = ["shortlist", "day1", "day2", "day3", "dead"].map((id) => ({ id, name: id }));

test("one step forward is free", () => {
  assert.equal(moveNeedsReason(order, "day1", "day2"), false);
  assert.equal(moveNeedsReason(order, "shortlist", "day1"), false);
});

test("staying put is free", () => {
  assert.equal(moveNeedsReason(order, "day2", "day2"), false);
});

test("skipping ahead needs a reason", () => {
  assert.equal(moveNeedsReason(order, "day1", "day3"), true);
  assert.equal(moveNeedsReason(order, "shortlist", "dead"), true);
});

test("going back needs a reason, even one step", () => {
  assert.equal(moveNeedsReason(order, "day2", "day1"), true);
  assert.equal(moveNeedsReason(order, "dead", "shortlist"), true);
});

test("the last day into Dead is free; Dead from an earlier day still asks", () => {
  const amp = ["Write-up done", "Day 1", "Day 7", "Day 8 · Email 4", "Audit sent", "Replied", "Parked for later", "Dead"].map((name) => ({ id: name, name }));
  assert.equal(moveNeedsReason(amp, "Day 8 · Email 4", "Dead"), false);
  assert.equal(moveNeedsReason(amp, "Day 7", "Dead"), true);
  // after a reply, any move forward is free (20 Nov 2026)
  assert.equal(moveNeedsReason(amp, "Replied", "Dead"), false);
  assert.equal(moveNeedsReason(amp, "Day 8 · Email 4", "Replied"), true);
});

test("an unknown stage needs a reason", () => {
  assert.equal(moveNeedsReason(order, "gone", "day1"), true);
  assert.equal(moveNeedsReason(order, "day1", "gone"), true);
});

test("tags must belong to the field", () => {
  assert.deepEqual(cleanValue("select", ["a"], ["a", "b"]), { value: ["a"] });
  assert.ok("error" in cleanValue("select", ["z"], ["a"]));
  assert.ok("error" in cleanValue("select", ["a", "b"], ["a", "b"]));
  assert.deepEqual(cleanValue("multi", ["a", "b", "a"], ["a", "b"]), { value: ["a", "b"] });
  assert.deepEqual(cleanValue("select", [], ["a"]), { value: null });
  assert.ok("error" in cleanValue("select", "a", ["a"]));
});

test("a count is a whole number with an optional remark", () => {
  assert.deepEqual(cleanValue("count", { n: 3, remark: " good hooks " }), { value: { n: 3, remark: "good hooks" } });
  assert.deepEqual(cleanValue("count", { n: null, remark: "" }), { value: null });
  assert.deepEqual(cleanValue("count", { n: "", remark: "only words" }), { value: { n: null, remark: "only words" } });
  assert.ok("error" in cleanValue("count", { n: 2.5, remark: "" }));
  assert.ok("error" in cleanValue("count", { n: -1, remark: "" }));
});

test("contacts keep only known channels and trim everything", () => {
  const r = cleanValue("contacts", [{ id: "p1", name: " Jarrid ", role: "CEO", channels: [{ kind: "email", value: " a@b.co " }, { kind: "fax", value: "1" }] }]);
  assert.deepEqual(r, { value: [{ id: "p1", name: "Jarrid", role: "CEO", channels: [{ kind: "email", value: "a@b.co" }] }] });
  assert.deepEqual(cleanValue("contacts", []), { value: null });
  assert.ok("error" in cleanValue("contacts", "nope"));
});

test("links drop empty rows", () => {
  assert.deepEqual(cleanValue("links", [{ label: "IG", url: "https://instagram.com/x" }, { label: "", url: "" }]), { value: [{ label: "IG", url: "https://instagram.com/x" }] });
});

test("checkbox, date and text", () => {
  assert.deepEqual(cleanValue("checkbox", true), { value: true });
  assert.deepEqual(cleanValue("checkbox", false), { value: null });
  assert.deepEqual(cleanValue("date", "2026-10-02"), { value: "2026-10-02" });
  assert.ok("error" in cleanValue("date", "02/10/2026"));
  assert.deepEqual(cleanValue("text", "  "), { value: null });
});

test("amounts read as typed on a lead", () => {
  for (const [t, n] of [["20,400", 20400], ["352", 352], ["2.2K", 2200], ["1.1M", 1100000], ["10k+", 10000], [" 951000 ", 951000]] as const) assert.equal(parseAmount(t), n, t);
  for (const t of ["", "N/A", "about 2K", "2.2.2"]) assert.equal(parseAmount(t), null, t);
});

test("a board filters on the values its leads actually have", () => {
  const fields = [
    { id: "opener", name: "Opener", kind: "select" as const, options: [{ id: "d1", name: "D1", color: "" }, { id: "d2", name: "D2", color: "" }, { id: "d3", name: "D3", color: "" }] },
    { id: "meme", name: "Meme board", kind: "select" as const, options: [{ id: "m1", name: "1", color: "" }] },
    { id: "people", name: "Contacts", kind: "contacts" as const, options: [] },
    { id: "subs", name: "Subscribers", kind: "text" as const, options: [] },
    { id: "note", name: "To check", kind: "text" as const, options: [] },
    { id: "bio", name: "Bio", kind: "text" as const, options: [] },
    { id: "links", name: "Links", kind: "links" as const, options: [] },
  ];
  const ana = { id: "c1", name: "Ana", role: "", channels: [{ kind: "email", value: "ana@x.com" }, { kind: "instagram", value: " " }] };
  const leads = [
    { values: { opener: ["d1"], meme: ["m1"], people: [ana], subs: "20,400", note: "Find first name", bio: "a" } },
    { values: { opener: ["d1"], people: [{ ...ana, channels: [{ kind: "youtube", value: "@b" }] }], subs: "2.2K", note: "Find first name", bio: "b" } },
    { values: { opener: ["d2", "gone"], people: [], subs: "N/A", bio: "c" } },
    ...Array.from({ length: 11 }, (_, i) => ({ values: { bio: `bio ${i}`, links: [{ label: "", url: "x" }] } })),
  ];
  const groups = facets(leads, fields);
  // Meme board, free text (13 bios) and links are left out; values no lead
  // has too, except a tag property's options, which all stay (0 for none yet)
  assert.deepEqual(groups.map((g) => [g.name, g.values.map((v) => `${v.label} ${v.count}`)]), [
    ["Opener", ["D1 2", "D2 1", "D3 0"]],
    ["Contacts", ["Has email 1", "Has YouTube 1", "No way to reach them 12"]],
    ["Subscribers", ["1K to 10K 1", "10K to 100K 1"]],
    ["To check", ["Find first name 2"]],
  ]);
  const shown = (picks: Record<string, string[]>) => leads.flatMap((l, i) => (passesFacets(l.values, picks, groups) ? [i] : []));
  assert.equal(shown({}).length, leads.length);
  // within a property any picked value, across properties all of them
  assert.deepEqual(shown({ opener: ["d1", "d2"] }), [0, 1, 2]);
  assert.deepEqual(shown({ opener: ["d1", "d2"], people: ["youtube"] }), [1]);
  assert.deepEqual(shown({ people: ["none"], opener: ["d2"] }), [2]);
  assert.deepEqual(shown({ subs: ["2"] }), [0]);
  // a property that isn't a filter any more doesn't count
  assert.deepEqual(shown({ meme: ["m1"] }).length, leads.length);
});

test("a count or contact with nothing in it isn't filled", () => {
  assert.equal(isFilled("count", { n: null, remark: "x" }), false);
  assert.equal(isFilled("contacts", [{ id: "1", name: "", role: "", channels: [] }]), false);
});

test("slugs never clash with a sibling", () => {
  assert.equal(uniqueSlug("Podcast", []), "podcast");
  assert.equal(uniqueSlug("Podcast", ["podcast"]), "podcast-2");
  assert.equal(uniqueSlug("Podcast!", ["podcast", "podcast-2"]), "podcast-3");
  assert.equal(uniqueSlug("  ", []), "page");
});

test("the Dream 156 template has 17 distinct stages", () => {
  assert.equal(DREAM_156.stages.length, 16);
  assert.equal(new Set(DREAM_156.stages.map((s) => s.name)).size, 16);
  for (const f of DREAM_156.fields) if (f.kind === "select") assert.ok(f.options?.length);
});

test("variables are found once each, in order", () => {
  assert.deepEqual(variablesIn(["Hey {{Name}}, your {{Guest}} episode", "{{ Name }} and {{Gap}}"]), ["Name", "Guest", "Gap"]);
});

test("a message fills what it knows and keeps the rest marked", () => {
  assert.equal(fillText("Hey {{Name}}, re {{Guest}}", { Name: "Ann" }), "Hey Ann, re {{Guest}}");
  assert.deepEqual(fillParts("Hi {{Name}}!", { Name: "Ann" }), [{ text: "Hi " }, { name: "Name", value: "Ann" }, { text: "!" }]);
  assert.deepEqual(fillParts("{{Gap}}", {}), [{ name: "Gap", value: null }]);
});

test("a lead's Name and Podcast fill themselves; typed values win", () => {
  const fields = [{ id: "c", kind: "contacts" as const }];
  const lead = { title: "Harlem Capital", values: { c: [{ id: "1", name: "Jarrid Tingle", role: "", channels: [] }] }, vars: {} };
  assert.deepEqual(leadVars(lead, fields), { Podcast: "Harlem Capital", Name: "Jarrid" });
  assert.deepEqual(leadVars({ ...lead, vars: { Name: "J", Guest: " " } }, fields), { Podcast: "Harlem Capital", Name: "J" });
  // a title is never the first name: "Hey Kristopher", not "Hey Dr.,"
  const dr = { ...lead, values: { c: [{ id: "1", name: "Dr. Kristopher Sanchez", role: "", channels: [] }] } };
  assert.equal(leadVars(dr, fields).Name, "Kristopher");
  assert.equal(varsFor({}, { id: "2", name: "Dr Simon Chard", role: "", channels: [] }).Name, "Simon");
  assert.deepEqual(varsFor({ A: "1" }, { id: "3", name: "Dr.", role: "", channels: [] }), { A: "1" });
  // typed for one person in the Fill in: theirs alone, over their first name
  const typed = { Name: "Lead", "Name@4": "Christopher" };
  assert.equal(varsFor(typed, { id: "4", name: "Chris Mediate", role: "", channels: [] }).Name, "Christopher");
  assert.equal(varsFor(typed, { id: "5", name: "Ann Lee", role: "", channels: [] }).Name, "Ann");
});

test("messages group by day, then by stage", () => {
  const st = (id: string, name: string) => ({ id, name, color: "blue" });
  const msg = (id: string, stageId: string) => ({ id, stageId, name: id, channel: "email", subject: "", body: "", note: "" });
  const stages = [st("a", "Dream List"), st("b", "Day 1 · Email 1"), st("c", "Day 1 · LinkedIn note"), st("d", "Day 2 · Instagram 1"), st("e", "Replied"), st("f", "Dead")];
  const groups = messageGroups({ stages, messages: [msg("e1", "b"), msg("l1", "c"), msg("i1", "d"), msg("r1", "e"), msg("r2", "e")] });
  assert.deepEqual(groups.map((g) => [g.title, g.items.map((m) => m.id)]), [["Day 1", ["e1", "l1"]], ["Day 2", ["i1"]], ["Replied", ["r1", "r2"]]]);
  assert.equal(dayOf("Day 12 · Email 9"), 12);
  assert.equal(dayOf("Daydream"), null);
  assert.equal(dayOf("Audit sent"), null);
});

// the podcast board's shape: three before reaching out, two days, the end
const outreach = ["Dream List", "Ready to reach out", "Day 1", "Day 2 · Instagram 1", "Replied", "Dead"].map((name, i) => ({ id: `s${i}`, name }));
const lead = (stageId: string, more: Partial<{ reached: boolean }> = {}) => ({ stageId, reached: false, ...more });

test("opens and replies show from Day 1 on", () => {
  assert.equal(tracksOutreach(outreach, lead("s1")), false);
  assert.equal(tracksOutreach(outreach, lead("s2")), true);
  assert.equal(tracksOutreach(outreach, lead("s4")), true);
  assert.equal(tracksOutreach(outreach, lead("s5")), false);
  assert.equal(tracksOutreach(outreach, lead("s5", { reached: true })), true);
});

// Day 1: email and LinkedIn; Day 2: Instagram; Day 3: email
const days = {
  stages: ["Ready to reach out", "Day 1", "Day 2 · Instagram 1", "Day 3 · Email 2", "Replied"].map((name, i) => ({ id: `d${i}`, name, color: "blue" })),
  messages: [
    { id: "e1", stageId: "d1", channel: "email" },
    { id: "l1", stageId: "d1", channel: "linkedin" },
    { id: "i1", stageId: "d2", channel: "instagram" },
    { id: "e2", stageId: "d3", channel: "email" },
  ].map((m) => ({ ...m, name: m.id, subject: "", body: "", note: "" })),
};

test("Instagram and LinkedIn are reached by the furthest day a lead has been on", () => {
  assert.deepEqual(markedOn(days, 1), ["linkedin"]);
  assert.deepEqual(markedOn(days, 3), []);
  assert.deepEqual(reachedByDay(days, ["Ready to reach out"]), []);
  assert.deepEqual(reachedByDay(days, ["Day 1"]), ["linkedin"]);
  // moved on to Replied after Day 2: both, by its record
  assert.deepEqual(reachedByDay(days, ["Replied", "Day 1", "Day 2 · Instagram 1"]), ["instagram", "linkedin"]);
});

test("a card's buttons follow the platform its day's message goes out on", () => {
  assert.equal(dayPlatform(days, {}, 1), "email");
  assert.equal(dayPlatform(days, { "day-1": "l1" }, 1), "linkedin");
  assert.equal(dayPlatform(days, {}, 2), "instagram");
  assert.equal(dayPlatform(days, {}, 9), null);
});

const person = (id: string, ...kinds: Contact["channels"][number]["kind"][]): Contact => ({ id, name: id, role: "", channels: kinds.map((kind) => ({ kind, value: `${id}@${kind}` })) });

test("a contact's day goes out where they can be reached, and their own pick wins", () => {
  // no email: Day 1 is the LinkedIn note for them
  assert.equal(dayPlatform(days, {}, 1, false, person("c1", "linkedin")), "linkedin");
  assert.equal(dayPlatform(days, {}, 1, false, person("c1", "email", "linkedin")), "email");
  // their own pick, then the lead's
  assert.equal(dayPlatform(days, { "day-1@c1": "l1" }, 1, false, person("c1", "email", "linkedin")), "linkedin");
  assert.equal(dayPlatform(days, { "day-1": "l1" }, 1, false, person("c1", "email", "linkedin")), "linkedin");
  // nothing to reach them with: the day's own default still shows (greyed)
  assert.equal(dayPlatform(days, {}, 2, false, person("c1", "email")), "instagram");
});

test("the LinkedIn connection request goes out on the sequence's first LinkedIn day", () => {
  assert.equal(requestDay(days), 1);
  assert.equal(requestDay({ stages: days.stages, messages: days.messages.filter((m) => m.channel !== "linkedin") }), null);
});

test("a day's message before one is picked follows whether the email was opened", () => {
  const day2 = [{ name: "DAY 2 · INSTAGRAM 1 · DIDN'T OPEN EMAIL 1" }, { name: "DAY 2 · INSTAGRAM 1 · ALREADY OPENED EMAIL 1" }];
  assert.equal(defaultMessage(day2, false)?.name, day2[0].name);
  assert.equal(defaultMessage(day2, true)?.name, day2[1].name);
  // the other version is held back: "Didn't open" once opened, "Already opened" while not
  assert.deepEqual(day2.map((m) => misfitsOpens(m, true)), [true, false]);
  assert.deepEqual(day2.map((m) => misfitsOpens(m, false)), [false, true]);
  assert.equal(defaultMessage([{ name: "Email" }, { name: "LinkedIn" }], true)?.name, "Email");
});

test("a mark is set on a day for one contact, and cleared", () => {
  const set = withMark({}, { contact: "c1", platform: "instagram", kind: "seen", day: "day-2" }, "t");
  assert.deepEqual(set, { c1: { instagram: { seen: { day: "day-2", at: "t" } } } });
  assert.deepEqual(withMark(set, { contact: "c1", platform: "instagram", kind: "seen", day: null }), { c1: { instagram: {} } });
  // another contact's marks stay
  const two = withMark(set, { contact: "c2", platform: "instagram", kind: "replied", day: "day-2" }, "t");
  assert.deepEqual(Object.keys(two), ["c1", "c2"]);
});

test("clearing Accepted on LinkedIn clears that contact's reply too", () => {
  let m = withMark({}, { contact: "c1", platform: "linkedin", kind: "accepted", day: "day-1" }, "t");
  m = withMark(m, { contact: "c1", platform: "linkedin", kind: "replied", day: "day-1" }, "t");
  assert.ok(m.c1?.linkedin?.replied);
  assert.deepEqual(withMark(m, { contact: "c1", platform: "linkedin", kind: "accepted", day: null }), { c1: { linkedin: {} } });
});

test("marks kept by platform alone belong to the first contact", () => {
  const legacy = { instagram: { replied: { day: "day-2", at: "t" } }, c2: { linkedin: { accepted: { day: "day-1", at: "t" } } } };
  assert.deepEqual(readMarks(legacy, "c1"), { c2: legacy.c2, c1: { instagram: legacy.instagram } });
  assert.deepEqual(readMarks({ c1: { instagram: {} } }, "c1"), { c1: { instagram: {} } });
  assert.deepEqual(readMarks(null, "_"), {});
});

type T = { email?: { tracked?: boolean; opens?: number; replied?: boolean }; marks?: Marks; on?: Platform[] };
const row = ({ email = {}, marks = {}, on = [] }: T) => ({
  email: { sent: on.includes("email"), tracked: !!email.tracked, opens: email.opens ?? 0, openedBy: [], replied: email.replied ? { day: "day-1", at: "t", by: "Akash", address: "a@x.co" } : null, bounced: false },
  marks,
  reachedOn: on,
});
const seen = { day: "day-2", at: "t" };

test("the board's numbers, by lead, on each platform and on all", () => {
  const leads = [
    // emailed and tracked, opened twice
    row({ on: ["email", "linkedin"], email: { tracked: true, opens: 2 } }),
    // emailed and tracked, not opened; seen and replied on Instagram
    row({ on: ["email", "linkedin", "instagram"], email: { tracked: true }, marks: { c1: { instagram: { seen, replied: seen } } } }),
    // emailed from a computer without the tracker: no opens known, but it replied
    row({ on: ["email"], email: { replied: true } }),
    // emailed without the tracker, nothing back: reached, opens unknown
    row({ on: ["email"] }),
    // not reached anywhere yet
    row({}),
  ];
  // email: 4 reached, opens known for 3 (2 tracked, 1 replied), 2 opened, 1 replied
  assert.deepEqual(outreachStats(leads, "email"), { reached: 4, opened: 2, replied: 1, accepted: 0, openRate: 67, replyRate: 25, acceptRate: 0 });
  assert.deepEqual(outreachStats(leads, "instagram"), { reached: 1, opened: 1, replied: 1, accepted: 0, openRate: 100, replyRate: 100, acceptRate: 0 });
  // LinkedIn: reached by the day, nothing marked
  assert.deepEqual(outreachStats(leads, "linkedin"), { reached: 2, opened: 0, replied: 0, accepted: 0, openRate: 0, replyRate: 0, acceptRate: 0 });
  // all: each lead once
  assert.deepEqual(outreachStats(leads, null), { reached: 4, opened: 3, replied: 2, accepted: 0, openRate: 100, replyRate: 50, acceptRate: 0 });
});

test("a mark counts as reached even before its day", () => {
  assert.equal(outreachStats([row({ marks: { c1: { linkedin: { seen } } } })], "linkedin").reached, 1);
  assert.deepEqual(outreachStats([], null), { reached: 0, opened: 0, replied: 0, accepted: 0, openRate: 0, replyRate: 0, acceptRate: 0 });
});

test("a lead counts once however many of its people took the request or replied", () => {
  const accepted = { day: "day-1", at: "t" };
  const leads = [
    // two people on one lead: one accepted, the other accepted and replied
    row({ on: ["linkedin"], marks: { c1: { linkedin: { accepted } }, c2: { linkedin: { accepted, replied: accepted } } } }),
    // reached, nobody took it
    row({ on: ["linkedin"] }),
  ];
  assert.deepEqual(outreachStats(leads, "linkedin"), { reached: 2, opened: 1, replied: 1, accepted: 1, openRate: 100, replyRate: 50, acceptRate: 50 });
});

// Dream List, Shortlisted, Ready, Day 1 (email and LinkedIn on one stage), Day 2, Day 7 on two stages, then the replies
const seq = { stages: ["Dream List", "Shortlisted", "Ready to reach out", "Day 1", "Day 2 · Instagram 1", "Day 7 · Instagram 3", "Day 7 · LinkedIn 3", "Replied", "Dead"].map((name, i) => ({ id: `t${i}`, name, color: "default" })), messages: [["t3", "email"], ["t3", "linkedin"], ["t4", "instagram"], ["t5", "instagram"], ["t6", "linkedin"], ["t7", "email"]].map(([stageId, channel], i) => ({ id: `m${i}`, stageId, name: `m${i}`, channel, subject: "", body: "", note: "" })) };
const shape = (stageId: string) => messagePhases(seq, stageId).map((p) => `${p.title}:${p.when ?? "-"}:${p.messages.map((m) => m.id).join("+")}`);

test("before Ready to reach out (Dream List, Shortlisted) there is nothing to send", () => {
  assert.deepEqual(shape("t0"), []);
  assert.deepEqual(shape("t1"), []);
});
test("in Ready to reach out every day shows, Day 1 next", () => {
  assert.deepEqual(shape("t2"), ["Day 1:next:m0+m1", "Day 2:-:m2", "Day 7:-:m3+m4"]);
});
test("on a day: the days before it done, that day now and the next one", () => {
  assert.deepEqual(shape("t3"), ["Day 1:now:m0+m1", "Day 2:next:m2"]);
  assert.deepEqual(shape("t4"), ["Day 1:done:m0+m1", "Day 2:now:m2", "Day 7:next:m3+m4"]);
  assert.deepEqual(shape("t6"), ["Day 1:done:m0+m1", "Day 2:done:m2", "Day 7:now:m3+m4"]);
});
test("outside the sequence a stage shows its own", () => {
  assert.deepEqual(shape("t7"), ["Replied:now:m5"]);
  assert.deepEqual(shape("t8"), []);
});

test("a day's messages are picked by platform, or by what sets them apart", () => {
  const day1 = [{ channel: "email", name: "DAY 1 · EMAIL 1 · ALL ACCOUNTS" }, { channel: "linkedin", name: "DAY 1 · LINKEDIN · ALL ACCOUNTS" }];
  assert.deepEqual(day1.map((m) => optionLabel(day1, m)), ["Email", "LinkedIn"]);
  const day2 = [{ channel: "instagram", name: "DAY 2 · INSTAGRAM 1 · DIDN'T OPEN EMAIL 1" }, { channel: "instagram", name: "DAY 2 · INSTAGRAM 1 · ALREADY OPENED EMAIL 1" }];
  assert.deepEqual(day2.map((m) => optionLabel(day2, m)), ["Didn't open Email 1", "Already opened Email 1"]);
});

test("unique reach outs count each lead once, total every reach out", () => {
  const move = (fromStage: string, toStage: string) => ({ kind: "moved", fromStage, toStage });
  const r = reachOutDays([{ kind: "created", fromStage: null, toStage: "Ready to reach out" }, move("Ready to reach out", "Day 1"), move("Day 1", "Day 2 · Instagram 1"), move("Day 2 · Instagram 1", "Day 1"), move("Day 1", "Day 2 · Instagram 1"), move("Day 2 · Instagram 1", "Replied")], "Replied");
  // back to Day 1 isn't one; on to Day 2 again is
  assert.deepEqual(r, { first: 1, next: [2, 2] });
  assert.deepEqual(reachOutDays([{ kind: "created", fromStage: null, toStage: "Day 1" }], "Day 1"), { first: 1, next: [] });
  assert.deepEqual(reachOutDays([], "Day 1"), { first: 1, next: [] });
  assert.deepEqual(reachOutDays([], "Ready to reach out"), { first: null, next: [] });
  const lead = (first: number | null, next: number[]) => ({ reachOuts: { first, next }, picks: {}, email: row({}).email });
  // 5 leads into Day 1, on to 2 and to 3 (and 1 never reached): 5 unique, 15 total
  const leads = [...Array(5)].map(() => lead(1, [2, 3])).concat(lead(null, []));
  assert.deepEqual(reachOutCounts(days, leads, null), { unique: 5, total: 15 });
  // by platform, every platform a day has: Day 1 email and LinkedIn, Day 2 Instagram, Day 3 email
  assert.deepEqual(reachOutCounts(days, leads, "email"), { unique: 5, total: 10 });
  assert.deepEqual(reachOutCounts(days, leads, "instagram"), { unique: 5, total: 5 });
  assert.deepEqual(reachOutCounts(days, leads, "linkedin"), { unique: 5, total: 5 });
});

test("a board with a day sequence is in sections: in process to the last day and Dead, the rest replied", () => {
  const names = ["Dream List", "Ready to reach out", "Day 1", "Day 8 · Email 4", "Audit sent", "Replied", "No reply after the audit", "Parked for later", "Dead"];
  assert.deepEqual(stageSections(names.map((name) => ({ name }))), ["process", "process", "process", "process", "replied", "replied", "replied", "replied", "process"]);
  assert.equal(stageSections([{ name: "To do" }, { name: "Done" }]), null);
});

test("a lead's window shows every day as a tab, done, today and next", () => {
  // Dream list, then the fixture: Ready to reach out (d0), Day 1 to 3, Replied (d4)
  const ready = { stages: [{ id: "r", name: "Dream list", color: "default" }, ...days.stages], messages: [...days.messages, { id: "x", stageId: "d4", channel: "email", name: "Thanks", subject: "", body: "", note: "" }] };
  // before Ready to reach out: every day, none marked
  assert.deepEqual(sequenceTabs(ready, "r").map((t) => [t.title, t.when]), [["Day 1", null], ["Day 2", null], ["Day 3", null]]);
  const fromReady = sequenceTabs(ready, "d0");
  assert.deepEqual(fromReady.map((t) => [t.title, t.when]), [["Day 1", "next"], ["Day 2", null], ["Day 3", null]]);
  assert.equal(fromReady[0].sub, "Day 1 · Email + LinkedIn");
  assert.equal(fromReady[1].sub, "Day 2 · Instagram 1");
  assert.deepEqual(sequenceTabs(ready, "d2").map((t) => t.when), ["done", "now", "next"]);
  // after a reply: no days, the Replied row's stages
  assert.deepEqual(sequenceTabs(ready, "d4").map((t) => [t.title, t.when]), [["Replied", "now"]]);
});

test("after a reply the window steps through the Replied row, not the days", () => {
  const names = ["Ready to reach out", "Day 1", "Day 2", "Replied", "Stage 1", "Loom follow-up 2", "Stage 3", "Parked for later", "Dead"];
  const stages = names.map((name, i) => ({ id: `s${i}`, name, color: "default" }));
  const msg = (stageId: string, channel: string, name: string) => ({ id: `${stageId}-${channel}-${name}`, stageId, channel, name, subject: "", body: "", note: "" });
  const board = { stages, messages: [msg("s1", "email", "Day 1"), msg("s2", "instagram", "Day 2"), msg("s3", "email", "Reply"), msg("s4", "email", "Loom follow-up 1 · Loom not seen"), msg("s5", "email", "Loom follow-up 2")] };
  const tabs = (at: string) => sequenceTabs(board, at).map((t) => `${t.step}:${t.title}:${t.when ?? "-"}`);
  // renamed or not, a stage is a step when there's something to do on it:
  // messages, the reply (Replied), the day to come back (Parked); Stage 3,
  // with none, isn't one (21 Nov 2026)
  assert.deepEqual(tabs("s3"), ["1:Replied:now", "2:Stage 1:next", "3:Loom follow-up 2:-", "4:Parked for later:-"]);
  assert.deepEqual(tabs("s5"), ["1:Replied:done", "2:Stage 1:done", "3:Loom follow-up 2:now", "4:Parked for later:next"]);
  // a lead sitting on the empty stage: what came before is done, the rest next
  assert.deepEqual(tabs("s6"), ["1:Replied:done", "2:Stage 1:done", "3:Loom follow-up 2:done", "4:Parked for later:next"]);
  // In process (and Dead) keep the days
  assert.deepEqual(sequenceTabs(board, "s2").map((t) => t.title), ["Day 1", "Day 2"]);
  assert.deepEqual(sequenceTabs(board, "s8").map((t) => t.title), ["Day 1", "Day 2"]);
  // a Replied row with no messages anywhere: the days, as before
  const bare = { stages, messages: board.messages.slice(0, 2) };
  assert.deepEqual(sequenceTabs(bare, "s3").map((t) => t.title), ["Day 1", "Day 2"]);
});

test("a stage's version picked once is picked on every platform", () => {
  const m = (id: string, channel: string, version: string) => ({ id, channel, name: `Loom follow-up 1 · ${version}` });
  const all = [m("en", "email", "Loom not seen"), m("es", "email", "Loom seen"), m("ln", "linkedin", "Loom not seen"), m("ls", "linkedin", "Loom seen")];
  const email = all.filter((x) => x.channel === "email");
  const linkedin = all.filter((x) => x.channel === "linkedin");
  assert.deepEqual(stageVersions([email, linkedin]), ["Loom not seen", "Loom seen"]);
  // nothing picked: the first; the email's version picked: LinkedIn follows
  assert.equal(chosenFor(linkedin, {}, "k", null, false, all)?.id, "ln");
  assert.equal(chosenFor(linkedin, { k: "es" }, "k", null, false, all)?.id, "ls");
  assert.equal(chosenFor(email, { k: "ls" }, "k", null, false, all)?.id, "es");
  // platforms that don't share versions get no stage switch
  assert.deepEqual(stageVersions([email, [m("x", "linkedin", "Other")]]), []);
  assert.deepEqual(stageVersions([email]), []);
});

test("a day's stage keeps its day number whatever it's renamed to", () => {
  assert.equal(keepDay("Day 1", "Anime"), "Day 1 · Anime");
  assert.equal(keepDay("Day 4 · LinkedIn 1", "LinkedIn first"), "Day 4 · LinkedIn first");
  assert.equal(keepDay("Day 4 · LinkedIn 1", "Day 4 · LinkedIn DM"), "Day 4 · LinkedIn DM");
  assert.equal(keepDay("Day 4 · LinkedIn 1", "Day 9 · Oops"), "Day 4 · Oops");
  assert.equal(keepDay("Replied", "Interested"), "Interested");
});

test("a link is called something short", () => {
  assert.equal(linkName("YouTube channel", "https://youtube.com/@x"), "YouTube");
  assert.equal(linkName("Video named in the opener", "https://youtube.com/watch?v=1"), "Video");
  assert.equal(linkName("Reel named in the opener", "https://instagram.com/reel/1"), "Reel");
  assert.equal(linkName("Notion page", "https://a.notion.site/x"), "Notion");
  assert.equal(linkName("Notion page (YT 2)", "https://a.notion.site/x"), "Notion");
  assert.equal(linkName("Post with the keyword", "https://instagram.com/p/1"), "Post");
  assert.equal(linkName("Clinic Instagram", "https://instagram.com/c"), "Clinic Instagram");
  assert.equal(linkName("Website", "https://clinic.com"), "Website");
  assert.equal(linkName("", "https://www.youtube.com/@doc"), "YouTube");
  assert.equal(linkName("", "https://youtu.be/abc"), "Video");
  assert.equal(linkName("", "https://www.linkedin.com/in/doc"), "LinkedIn");
  assert.equal(linkName("", "https://clinic.com/about"), "clinic.com");
  // only a platform loses its trailing word, and only whole words count
  assert.equal(linkName("Instagram profile", "https://instagram.com/c"), "Instagram");
  assert.equal(linkName("Landing page", "https://clinic.com/l"), "Landing page");
  assert.equal(linkName("Second channel", "https://youtube.com/@b"), "Second channel");
  assert.equal(linkName("Post-op care guide", "https://clinic.com/p"), "Post-op care guide");
  assert.equal(linkName("Notion page 2", "https://a.notion.site/y"), "Notion");
  assert.equal(linkName("", "mailto:a@b.com"), "a@b.com");
});

test("a page's handle shows beside its name", () => {
  assert.equal(handleOf("https://www.instagram.com/drtimpearce/"), "@drtimpearce");
  assert.equal(handleOf("https://www.youtube.com/@DrTimPearce"), "@DrTimPearce");
  assert.equal(handleOf("https://www.youtube.com/c/DrTimPearce"), "@DrTimPearce");
  assert.equal(handleOf("https://www.linkedin.com/in/drtimpearce/"), "in/drtimpearce");
  assert.equal(handleOf("https://x.com/drtim"), "@drtim");
  assert.equal(handleOf("https://drtimpearce.com/"), "drtimpearce.com");
  assert.equal(handleOf("mailto:a@b.com"), "a@b.com");
  // a single video or post, a Notion page, a channel id: nothing to show
  assert.equal(handleOf("https://www.youtube.com/watch?v=gwdP1E1uEew"), null);
  assert.equal(handleOf("https://youtu.be/abc"), null);
  assert.equal(handleOf("https://www.youtube.com/channel/UCabc123"), null);
  assert.equal(handleOf("https://www.instagram.com/reel/Cx1/"), null);
  assert.equal(handleOf("https://adorable-tower-3f9.notion.site/3b9b6a2080448080"), null);
  assert.equal(handleOf(""), null);
});


test("an edit is kept per opener, so Days 1 and 2 still change with the opener", () => {
  const p = {
    drafts: { "m1#0": { subject: "", body: "main, edited" }, m3: { subject: "", body: "day 3, edited" } },
    openers: [
      { label: "Main", drafts: { m1: { subject: "", body: "main" }, m3: { subject: "", body: "day 3" } } },
      { label: "Backup", drafts: { m1: { subject: "", body: "backup" }, m3: { subject: "", body: "day 3" } } },
    ],
  };
  assert.equal(preparedFor(p, { opener: "0" }, "m1")?.body, "main, edited");
  assert.equal(preparedFor(p, { opener: "1" }, "m1")?.body, "backup");
  assert.equal(draftKey(p, { opener: "1" }, "m1"), "m1#1");
  // an edit of a message every opener shares is kept per opener too, but an old one on the message alone still shows
  assert.equal(preparedFor(p, { opener: "1" }, "m3")?.body, "day 3, edited");
  assert.equal(shownDraftKey(p, { opener: "1" }, "m3"), "m3");
  assert.equal(shownDraftKey(p, { opener: "1" }, "m1"), null);
  // a pick past the end falls back to the main opener, the same one the tab lights
  assert.equal(openerIndex(p, { opener: "5" }), 0);
  assert.equal(preparedFor(p, { opener: "5" }, "m1")?.body, "main, edited");
  // one opener: edits stay under the message alone
  assert.equal(draftKey({ drafts: {}, openers: [p.openers[0]] }, {}, "m1"), "m1");
});

test("an edited message: a changed value goes to the form, other changes keep the variables", () => {
  const t = "Hi {{Greeting name}},\n\nYour {{Top video}} video has {{Top video views}} views. See {{Link}}";
  const v = { "Greeting name": "Dr Kay", "Top video": "lysine", "Top video views": "88K" };
  const filled = fillText(t, v);
  assert.deepEqual(readEdit(t, v, filled), { same: true });
  // inside one value: its new wording
  assert.deepEqual(readEdit(t, v, filled.replace("88K", "90K")), { name: "Top video views", value: "90K" });
  assert.deepEqual(readEdit(t, v, filled.replace("lysine", "biotin")), { name: "Top video", value: "biotin" });
  assert.deepEqual(readEdit(t, v, filled.replace("lysine", "lysene")), { name: "Top video", value: "lysene" });
  assert.deepEqual(readEdit(t, v, filled.replace("Dr Kay", "Dr Kaye")), { name: "Greeting name", value: "Dr Kaye" });
  // anywhere else: the lead's own copy, the untouched values still variables
  const own = readEdit(t, v, filled.replace("video has", "video now has"));
  assert.deepEqual(own, { text: "Hi {{Greeting name}},\n\nYour {{Top video}} video now has {{Top video views}} views. See {{Link}}" });
  assert.equal(fillText((own as { text: string }).text, v), filled.replace("video has", "video now has"));
  // a change across a value bakes that one value in, and only that one
  assert.deepEqual(readEdit(t, v, filled.replace("lysine video", "lysine clip")), { text: "Hi {{Greeting name}},\n\nYour {{Top video}} clip has {{Top video views}} views. See {{Link}}" });
  const across = readEdit(t, v, filled.replace("lysine video", "biotin clip"));
  assert.deepEqual(across, { text: "Hi {{Greeting name}},\n\nYour biotin clip has {{Top video views}} views. See {{Link}}" });
  // typing right after a value is new text for this message, not a longer value
  assert.deepEqual(readEdit(t, v, filled.replace("lysine", "lysine tablets")), { text: "Hi {{Greeting name}},\n\nYour {{Top video}} tablets video has {{Top video views}} views. See {{Link}}" });
  assert.deepEqual(readEdit(t, v, filled.replace("88K views", "88K+ views")), { text: "Hi {{Greeting name}},\n\nYour {{Top video}} video has {{Top video views}}+ views. See {{Link}}" });
  // a value emptied is a text change; an unfilled variable stays as it was
  assert.deepEqual(readEdit(t, v, filled.replace("lysine", "")), { text: "Hi {{Greeting name}},\n\nYour  video has {{Top video views}} views. See {{Link}}" });
  assert.deepEqual(readEdit(t, v, filled.replace("See {{Link}}", "See {{Link}} now")), { text: "Hi {{Greeting name}},\n\nYour {{Top video}} video has {{Top video views}} views. See {{Link}} now" });
});

test("an edited message: the cases the review found", () => {
  const t = "your {{Latest video}} video. Hi {{Name}}, see {{Link}}\n\nBest,\n{{Sender}}";
  const v = { "Latest video": "mushrooms for wellness", Name: "Jon", Sender: "Ashmit" };
  const filled = fillText(t, v);
  // the last word(s) of a value taken out: a shorter value
  assert.deepEqual(readEdit(t, v, filled.replace("mushrooms for wellness", "mushrooms for")), { name: "Latest video", value: "mushrooms for" });
  assert.deepEqual(readEdit(t, v, filled.replace("mushrooms for wellness", "mushrooms")), { name: "Latest video", value: "mushrooms" });
  // two separate edits: the variables between them stay variables
  assert.deepEqual(readEdit(t, v, filled.replace("your", "Your").replace("Best,", "Thanks,")), { text: "Your {{Latest video}} video. Hi {{Name}}, see {{Link}}\n\nThanks,\n{{Sender}}" });
  // a link typed over {{Link}} fills it
  assert.deepEqual(readEdit(t, v, filled.replace("{{Link}}", "https://easeus.media")), { name: "Link", value: "https://easeus.media" });
  // Name can't change here: typed onto, it's written in, not glued on
  assert.deepEqual(readEdit(t, v, filled.replace("Jon", "Jonathan"), ["Name"]), { text: "your {{Latest video}} video. Hi Jonathan, see {{Link}}\n\nBest,\n{{Sender}}" });
  // a line break is never a value
  assert.ok("text" in readEdit(t, v, filled.replace("mushrooms for", "mushrooms\nfor")));
});

test("a reply's subject reads back against the \"Re: \" it shows", () => {
  const re = "Re: {{Guest}} on {{Podcast}}";
  const v = { Guest: "Kay", Podcast: "Health Hour" };
  // left as it was: nothing of its own, so it still follows the thread
  assert.deepEqual(readEdit(re, v, fillText(re, v), ["Name"]), { same: true });
  assert.deepEqual(readEdit(re, v, "Re: Kaye on Health Hour", ["Name"]), { name: "Guest", value: "Kaye" });
  assert.deepEqual(readEdit(re, v, "Re: Kay on Health Hour (follow-up)", ["Name"]), { text: "Re: {{Guest}} on {{Podcast}} (follow-up)" });
});

test("an opener's own messages are approved per opener; an older approval still counts", () => {
  const openers = [
    { label: "Main", drafts: { e1: { subject: "Hi", body: "main" }, e2: { subject: "", body: "day 3" } } },
    { label: "Backup", drafts: { e1: { subject: "Hi", body: "backup" }, e2: { subject: "", body: "day 3" } } },
  ];
  assert.deepEqual([...openerOwn(openers)], ["e1"]);
  assert.deepEqual([...openerOwn([openers[0]])], []);
  const c = person("c1", "email");
  assert.equal(approvalKey({ openers }, { opener: "1" }, "e1", c), "e1#1@c1");
  assert.equal(approvalKey({ openers }, {}, "e1", c, 1), "e1#1@c1");
  assert.equal(approvalKey({ openers }, { opener: "1" }, "e2", c), "e2@c1");
  // one opener: what it carries is approved under it, so a backup added later starts unapproved
  assert.equal(approvalKey({ openers: [openers[0]] }, {}, "e1", null), "e1#0");
  assert.equal(approvalKey({ openers: [openers[0]] }, {}, "t1", null), "t1");
  const at = { by: "A", at: "2026-10-23" };
  assert.equal(approvalIn({ "e1@c1": at }, "e1#1@c1"), at);
  assert.equal(approvalIn({ "e1#0@c1": at }, "e1#1@c1"), null);
  assert.equal(approvalIn({ "e1#0": at }, "e1#0"), at);
  // approved under the one opener, then a backup is added: its own Day 1 isn't approved, a message they word alike is
  const single = { [approvalKey({ openers: [openers[0]] }, {}, "e1", c)]: at, [approvalKey({ openers: [openers[0]] }, {}, "e2", c)]: at };
  assert.equal(approvalIn(single, approvalKey({ openers }, {}, "e1", c)), at);
  assert.equal(approvalIn(single, approvalKey({ openers }, { opener: "1" }, "e1", c)), null);
  assert.equal(approvalIn(single, approvalKey({ openers }, { opener: "1" }, "e2", c)), at);
  // one from before (unscoped) still counts under one opener; taking one off takes the one standing for it
  assert.equal(approvalIn({ "e1@c1": at }, approvalKey({ openers: [openers[0]] }, {}, "e1", c)), at);
  assert.deepEqual(approvalKeys("e1#0@c1"), ["e1#0@c1", "e1@c1"]);
  assert.deepEqual(approvalKeys("e2@c1"), ["e2@c1", "e2#0@c1"]);
  assert.deepEqual(approvalKeys("e2"), ["e2", "e2#0"]);
});

test("into the Replied row, only that step's own messages wait on approval, never the days", () => {
  const at = { by: "A", at: "2026-11-28" };
  const none = { drafts: {}, openers: [] };
  const board = {
    stages: [...days.stages, { id: "r1", name: "Audit sent", color: "blue" }, { id: "r2", name: "Call booked", color: "blue" }],
    messages: [...days.messages, { id: "loom", stageId: "r1", channel: "email", name: "Loom · Email", subject: "", body: "", note: "" }],
  };
  const ann = person("ann", "email");
  const nothing = { vars: {}, picks: {}, approvals: {} };
  // to a day stage: every day, as before
  assert.deepEqual(approvalsMissing(board, nothing, none, [ann], false, true, "d1").map((m) => m.message?.id), ["e1", "e2"]);
  // to Replied or Call booked (no messages of their own): nothing, the days unapproved
  assert.deepEqual(approvalsMissing(board, nothing, none, [ann], false, true, "d4"), []);
  assert.deepEqual(approvalsMissing(board, nothing, none, [ann], false, true, "r2"), []);
  // to Audit sent: its own message, named by its step
  const left = approvalsMissing(board, nothing, none, [ann], false, true, "r1");
  assert.deepEqual(left.map((m) => m.message?.id), ["loom"]);
  assert.equal(unapprovedText(left), "Approve every message first: Audit sent · Loom · Email for ann.");
  assert.deepEqual(approvalsMissing(board, { ...nothing, approvals: { "loom@ann": at } }, none, [ann], false, true, "r1"), []);
});

test("a lead goes into Ready to reach out only once every message it can be sent is approved", () => {
  const at = { by: "A", at: "2026-10-23" };
  const openers = [
    { label: "Main", drafts: { e1: { subject: "", body: "main" } } },
    { label: "Backup", drafts: { e1: { subject: "", body: "backup" } } },
  ];
  const all = (c: string, ...ids: string[]) => Object.fromEntries(ids.map((id) => [`${id}@${c}`, at]));
  const none = { drafts: {}, openers: [] };
  // no contacts: the lead itself, every day's message on every platform
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: {} }, none, []).map((m) => [m.day, m.message?.id, m.contact]), [[1, "e1", null], [1, "l1", null], [2, "i1", null], [3, "e2", null]]);
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: { e1: at, l1: at, i1: at, e2: at } }, none, []), []);
  // a day they can't be reached on (Day 2's Instagram) is off for them: nothing to approve
  const ann = person("ann", "email", "linkedin");
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: all("ann", "e1", "l1", "e2") }, none, [ann]), []);
  // turned on by hand (the podcast's own Instagram), it's due; LinkedIn turned off, Day 1's note isn't
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: { "send:instagram@ann": "on", "send:linkedin@ann": "off" }, approvals: all("ann", "e1", "e2") }, none, [ann]).map((m) => m.message?.id), ["i1"]);
  // no handle added: off until one is, or it's switched on
  assert.equal(dayOff([{ channel: "instagram" }], person("nb"), {}), true);
  assert.equal(dayOff([{ channel: "instagram" }], person("nb"), { "send:instagram@nb": "on" }), false);
  assert.equal(dayOff([{ channel: "email" }], null, { "send:email": "off" }), true);
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: all("ann", "e1", "l1", "i1", "e2") }, none, [ann]), []);
  // everyone on the lead, each on their own
  const bo = person("bo", "email");
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: all("ann", "e1", "l1", "e2") }, none, [ann, bo]).map((m) => `${m.message?.id}@${m.contact?.id}`), ["e1@bo", "e2@bo"]);
  // the opener in use: its own message under it, or approved before openers had their own
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: { opener: "1" }, approvals: { ...all("bo", "e2", "i1"), "e1#0@bo": at } }, { drafts: {}, openers }, [bo]).map((m) => m.message?.id), ["e1"]);
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: { opener: "1" }, approvals: { ...all("bo", "e2", "i1"), "e1#1@bo": at } }, { drafts: {}, openers }, [bo]), []);
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: { opener: "1" }, approvals: all("bo", "e1", "e2", "i1") }, { drafts: {}, openers }, [bo]), []);
  // the error names the first still to approve, and how many more
  const left = approvalsMissing({ ...days, messages: days.messages.map((m) => ({ ...m, name: m.id === "e2" ? "Day 3 · Email 2" : m.name })) }, { vars: {}, picks: {}, approvals: all("bo", "e1", "i1") }, none, [{ ...bo, name: "Dr Karandish" }]);
  assert.equal(unapprovedText(left), "Approve every message first: Day 3 · Email 2 for Dr Karandish.");
  assert.equal(unapprovedText(approvalsMissing(days, { vars: {}, picks: {}, approvals: {} }, none, [])), "Approve every message first: Day 1 · e1 and 3 more.");
  // on a board that keeps people: nobody on the lead, or nobody reachable, never passes
  assert.equal(unapprovedText(approvalsMissing(days, { vars: {}, picks: {}, approvals: {} }, none, [], false, true)), "Add a contact first.");
  const nobody = { ...person("nb"), name: "Dr K" };
  assert.equal(unapprovedText(approvalsMissing(days, { vars: {}, picks: {}, approvals: {} }, none, [nobody], false, true)), "Add an email, LinkedIn or Instagram for Dr K first.");
  assert.deepEqual(approvalsMissing(days, { vars: {}, picks: {}, approvals: {} }, none, [nobody]), []);
  // a day picked by whether its email was opened, as the day strip picks it
  const day2 = { stages: days.stages, messages: [{ id: "no", stageId: "d2", channel: "instagram", name: "Didn't open Email 1", subject: "", body: "" }, { id: "yes", stageId: "d2", channel: "instagram", name: "Already opened Email 1", subject: "", body: "" }] };
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: {}, approvals: { yes: at } }, none, [], true), []);
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: {}, approvals: { yes: at } }, none, []).map((m) => m.message?.id), ["no"]);
  // before Day 1 (opened not known yet): both versions, unless one was picked
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: {}, approvals: {} }, none, [], null).map((m) => m.message?.id), ["no", "yes"]);
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: {}, approvals: { yes: at } }, none, [], null).map((m) => m.message?.id), ["no"]);
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: {}, approvals: { yes: at, no: at } }, none, [], null), []);
  assert.deepEqual(approvalsMissing(day2, { vars: {}, picks: { "day-2": "yes" }, approvals: { yes: at } }, none, [], null), []);
});

test("a day is done, and a lead goes on, only once the fill-ins its messages use are filled", () => {
  const at = { by: "A", at: "2026-10-23" };
  const none = { drafts: {}, openers: [] };
  const words: Record<string, { subject: string; body: string }> = {
    e1: { subject: "{{Name}}, a quick one", body: "Here: {{Link}}" },
    l1: { subject: "", body: "Saw {{Note}}" },
    i1: { subject: "", body: "Loved {{Reel}}" },
    e2: { subject: "", body: "{{Link}} again, {{Peak views}} views" },
  };
  const board = { ...days, messages: days.messages.map((m) => ({ ...m, ...words[m.id] })) };
  const bo = person("bo", "email");
  const approved = Object.fromEntries(["e1", "i1", "e2"].map((id) => [`${id}@bo`, at]));
  const lead = (vars: Record<string, string>) => ({ vars, picks: {}, approvals: approved });
  // approved, but {{Link}} is empty: the day waits; Name is bo's own first name
  assert.deepEqual(dayLeft(board.messages.filter((m) => m.stageId === "d1"), "day-1", lead({}), none, bo, false), { due: [board.messages[0]], approve: [], fill: ["Link"] });
  assert.deepEqual(dayLeft(board.messages.filter((m) => m.stageId === "d1"), "day-1", lead({ Link: "x.com" }), none, bo, false).fill, []);
  // each empty fill-in once for the lead, first, and only from what they're sent: LinkedIn's {{Note}}
  // isn't one, nor Day 2's {{Reel}} (nothing reaches bo that day: it's off for him)
  const left = approvalsMissing(board, lead({}), none, [bo]);
  assert.deepEqual(left.map((m) => m.fill), ["Link", "Peak views"]);
  assert.deepEqual(approvalsMissing(board, lead({ Link: "x.com", "Peak views": "9K" }), none, [bo]), []);
  assert.deepEqual(approvalsMissing(board, lead({ Link: "x.com", "Peak views": "9K" }), none, [person("cy", "email", "instagram")]).flatMap((m) => m.fill ?? []), ["Reel"]);
  // the lead's own wording counts, not the template's
  assert.deepEqual(approvalsMissing(board, lead({ Link: "x.com" }), { drafts: { e2: { subject: "", body: "Following up" } }, openers: [] }, [bo]), []);
  // someone with no handle is sent nothing, so there's nothing to fill: adding one is what's said
  assert.equal(unapprovedText(approvalsMissing(board, lead({}), none, [{ ...person("nb"), name: "Dr K" }], false, true)), "Add an email, LinkedIn or Instagram for Dr K first.");
  // no one on it: Name has to be typed
  assert.deepEqual(approvalsMissing(board, { vars: { Link: "x.com", Reel: "r", Note: "n", "Peak views": "9K" }, picks: {}, approvals: { e1: at, l1: at, i1: at, e2: at } }, none, []).map((m) => m.fill), ["Name"]);
  // said first, before what's still to approve
  const both = approvalsMissing(board, { vars: { Reel: "r" }, picks: {}, approvals: Object.fromEntries(["i1", "e2"].map((id) => [`${id}@bo`, at])) }, none, [bo]);
  assert.deepEqual(unapprovedLines(both), ["Fill in Link", "Fill in Peak views", "Approve Day 1 · e1 for bo"]);
  assert.equal(unapprovedText(both), "Fill in Link and Peak views first.");
  assert.equal(unapprovedText(approvalsMissing(board, lead({}), none, [person("cy", "email", "instagram")])), "Fill in Link, Reel and Peak views first.");
});

test("Opener and Country lead the filters, read without their codes", () => {
  assert.equal(leadingFacet({ name: "Opener", kind: "tag" }), true);
  assert.equal(leadingFacet({ name: "Country", kind: "tag" }), true);
  assert.equal(leadingFacet({ name: "Subscribers", kind: "range" }), false);
  assert.equal(facetLabel("D1 · Old hit still on top"), "Old hit still on top");
  assert.equal(facetLabel("USA"), "USA");
});

test("a lead's email counts from when each address was put on it", () => {
  const person = (email: string, since?: string): Contact => ({ id: "c1", name: "Ezee", role: "Host", channels: [{ kind: "email", value: email, ...(since ? { since } : {}) }] });
  const before = { f: [person("old@x.com")] };
  // an address already on the lead keeps no stamp; a new one is stamped now; a browser's stamp is ignored
  const saved = stampEmails([{ ...person("old@x.com"), channels: [{ kind: "email", value: "Old@x.com", since: "2020-01-01T00:00:00Z" }, { kind: "email", value: "new@x.com" }] }], before, "2026-10-26T07:48:00.000Z");
  assert.deepEqual(saved[0].channels, [{ kind: "email", value: "Old@x.com" }, { kind: "email", value: "new@x.com", since: "2026-10-26T07:48:00.000Z" }]);
  // saved again later: the stamp stays
  assert.equal(stampEmails(saved, { f: saved }, "2026-11-01T00:00:00.000Z")[0].channels[1].since, "2026-10-26T07:48:00.000Z");
  // counted from the lead's added day, or the stamp when later, an hour's grace either way
  const added = new Date("2026-10-09T10:30:00Z");
  const starts = emailStarts({ f: saved }, added);
  assert.equal(starts.get("old@x.com"), added.getTime() - 3_600_000);
  assert.equal(starts.get("new@x.com"), Date.parse("2026-10-26T07:48:00Z") - 3_600_000);
});

test("a card pins the lead's channel by default; any page can be pinned or unpinned", () => {
  const yt = "https://www.youtube.com/@show";
  const ig = "https://instagram.com/show";
  const notion = "https://app.notion.com/p/abc";
  // the channel (as channelOf / instagramOf read it) comes first, written as it's found
  assert.deepEqual(pinnedPages(["channel"], [notion, ig, yt], yt), [yt]);
  assert.deepEqual(pinnedPages(["channel"], [notion], "https://www.instagram.com/show/"), ["https://www.instagram.com/show/"]);
  assert.deepEqual(pinnedPages(["channel"], [notion], null), []);
  assert.deepEqual(pinnedPages(["channel", "notion"], [notion, yt], "https://youtube.com/@show/"), ["https://youtube.com/@show/", notion]);
  // pinning Notion adds it; unpinning the channel's YouTube takes "channel" off
  assert.deepEqual(togglePagePin(["channel"], notion, yt), ["channel", "notion"]);
  assert.deepEqual(togglePagePin(["channel", "notion"], yt, yt), ["notion"]);
  // pinned by its platform and as the channel: off takes off both
  assert.deepEqual(togglePagePin(["channel", "youtube"], yt, yt), []);
  // Instagram beside a YouTube channel isn't the channel: tapping pins Instagram itself
  assert.deepEqual(togglePagePin(["channel"], ig, yt), ["channel", "instagram"]);
  // the channel's page pinned again brings back the channel, not every YouTube page
  assert.deepEqual(togglePagePin([], yt, yt), ["channel"]);
});

test("no lead goes into Ready to reach out or on from it until every message is approved", () => {
  const st = ["List", "Write-up done", "Ready to reach out", "Day 1", "Day 2 · Instagram 1", "Replied", "Dead"].map((name, i) => ({ id: `s${i}`, name }));
  assert.equal(needsApprovals(st, "s1"), false);
  for (const to of ["s2", "s3", "s4", "s5"]) assert.equal(needsApprovals(st, to), true);
  assert.equal(needsApprovals(st, "s6"), false);
  assert.equal(needsApprovals([{ id: "a", name: "Dead" }], "a"), false);
  // back from the Replied row into the days: only the reason
  assert.equal(needsApprovals(st, "s4", "s5"), false);
  assert.equal(needsApprovals(st, "s4", "s3"), true);
});

test("each person on a lead has their own copy of a message; the lead's copy stands for the rest", () => {
  const a = { id: "c1", name: "Michelle", role: "", channels: [] };
  const b = { id: "c2", name: "Carter", role: "", channels: [] };
  const shared = { subject: "", body: "Lead's copy" };
  const mine = { subject: "", body: "Michelle's copy" };
  const p = { drafts: { m1: shared, "m1@c1": mine }, openers: [] };
  assert.equal(preparedFor(p, {}, "m1", a)?.body, "Michelle's copy");
  assert.equal(preparedFor(p, {}, "m1", b)?.body, "Lead's copy");
  assert.equal(preparedFor(p, {}, "m1")?.body, "Lead's copy");
  assert.equal(shownDraftKey(p, {}, "m1", a), "m1@c1");
  assert.equal(shownDraftKey(p, {}, "m1", b), "m1");
  assert.equal(draftKey(p, {}, "m1", b), "m1@c2");
  assert.equal(shownDraftKey({ drafts: {}, openers: [] }, {}, "m1", a), null);
});

test("an import's openers for one of the lead's people become that person's own copies", () => {
  const michelle = { id: "c1", name: "Michelle Maiman", role: "", channels: [] };
  const carter = { id: "c2", name: "Carter Crowley", role: "", channels: [] };
  const d = (body: string) => ({ subject: "", body });
  const openers = [
    { label: "Community", drafts: { e1: d("Hey {{Name}}, with Carter"), e3: d("Community 3") } },
    { label: "Asset", drafts: { e1: d("Hey {{Name}}, with Carter"), e3: d("Asset 3") } },
    { label: "Carter · Community", drafts: { e1: d("Hey {{Name}}, with Michelle"), e3: d("Community 3") } },
    { label: "Carter · Asset", drafts: { e1: d("Hey {{Name}}, with Michelle"), e3: d("Asset 3 for Carter") } },
  ];
  const out = personOpeners(openers, [michelle, carter]);
  assert.deepEqual(out.openers.map((o) => o.label), ["Community", "Asset"]);
  assert.deepEqual(out.from, [0, 1]);
  // only where Carter's words differ, under the version they belong to
  assert.deepEqual(out.drafts, { "e1#0@c2": d("Hey {{Name}}, with Michelle"), "e1#1@c2": d("Hey {{Name}}, with Michelle"), "e3#1@c2": d("Asset 3 for Carter") });
  // a short form of their name, and a "Dr." before it
  const vic = { id: "c3", name: "Dr. Vic St. John", role: "", channels: [] };
  const jeffrey = { id: "c4", name: "Jeffrey Kruger", role: "", channels: [] };
  const named = (who: string) => personOpeners([openers[0], { label: `${who} · Community`, drafts: { e1: d("theirs") } }], [michelle, vic, jeffrey]).drafts;
  assert.deepEqual(named("Victor"), { "e1@c3": d("theirs") });
  // greeted as the file greets them, not by their contact's first name
  assert.deepEqual(personOpeners([openers[0], { label: "Victor · Community", drafts: { e1: d("Hey {{Name}},") } }], [michelle, vic]).drafts, { "e1@c3": d("Hey Victor,") });
  assert.deepEqual(named("Jeff"), { "e1@c4": d("theirs") });
  // a doctor board's "Main · D1…" and "Backup · D2…" are versions, not people
  const doc = [{ label: "Main · D1 Old hit", drafts: { e1: d("a") } }, { label: "Backup · D2 Swing", drafts: { e1: d("b") } }];
  assert.equal(personOpeners(doc, [michelle]).openers.length, 2);
});

test("a parked lead is reminded every day from its day, or the day after it was parked, while still parked", () => {
  const lead = (stage: string, vars: Record<string, string>, since = "2026-11-20") => ({ stage: { name: stage }, vars, since });
  const leads = [
    lead("Parked for later", { "parked:until": "2026-12-01" }),
    lead("Parked for later", { "parked:until": "2026-12-02" }),
    // reminded before: again, every day
    lead("Parked for later", { "parked:until": "2026-11-30", "parked:told": "2026-11-30" }),
    lead("Call booked", { "parked:until": "2026-11-30" }),
    // no day: from the day after it was parked
    lead("Parked for later", {}),
    lead("Parked for later", {}, "2026-12-01"),
    lead("Parked for later", { "parked:until": "" }, "2026-11-30"),
  ];
  assert.deepEqual(dueReminders(leads, "2026-12-01").map((l) => leads.indexOf(l)), [0, 2, 4, 6]);
});

test("after a reply any move forward is free; back still asks why", () => {
  const names = ["Ready to reach out", "Day 1", "Day 2", "Replied", "Audit sent", "Call booked", "Audit follow-up 1", "Parked for later", "Dead"];
  const stages = names.map((name, i) => ({ id: `s${i}`, name }));
  assert.equal(moveNeedsReason(stages, "s4", "s6"), false);
  assert.equal(moveNeedsReason(stages, "s4", "s8"), false);
  assert.equal(moveNeedsReason(stages, "s6", "s5"), true);
  assert.equal(moveNeedsReason(stages, "s1", "s3"), true);
});

test("a platform's numbered messages go together, not one picked", () => {
  const m = (name: string) => ({ name });
  assert.equal(isParts([m("Audit · LinkedIn · Message 1"), m("Audit · LinkedIn · Message 2")]), true);
  assert.equal(isParts([m("Loom follow-up 1 · Loom seen"), m("Loom follow-up 1 · Loom not seen")]), false);
  assert.equal(isParts([m("Audit · LinkedIn · Message 1")]), false);
});

test("a stage keeps what it's for whatever it's renamed to", () => {
  assert.equal(roleOf({ name: "Replied" }), "replied");
  assert.equal(roleOf({ name: "Parked for later" }), "parked");
  assert.equal(roleOf({ name: "Audit sent" }), null);
  // renamed: its role, kept on it, still says
  assert.equal(roleOf({ name: "They wrote back", role: "replied" }), "replied");
  assert.equal(roleOf({ name: "Future", role: "parked" }), "parked");
  const lead = { stage: { name: "Future", role: "parked" }, vars: { "parked:until": "2026-12-01" }, since: "2026-11-20" };
  assert.equal(dueReminders([lead], "2026-12-01").length, 1);
});

test("more than one reply: the first keeps the old names, the count is the highest one filled", () => {
  assert.deepEqual(replyKeys(1), { text: "reply:text", on: "reply:on", from: "reply:from", who: "reply:who" });
  assert.deepEqual(replyKeys(3), { text: "reply:text:3", on: "reply:on:3", from: "reply:from:3", who: "reply:who:3" });
  assert.equal(replyCount({}), 1);
  assert.equal(replyCount({ "reply:text": "Hi", "reply:on:2": "instagram", "reply:text:3": "" }), 2);
  assert.ok(REPLY_KEY.test("reply:from:20") && !REPLY_KEY.test("reply:text:1") && !REPLY_KEY.test("reply:text:21"));
});

test("a lead's podcast name shows only when it isn't the lead's own", () => {
  assert.equal(podcastName({ title: "Citizen Marketing", vars: { Podcast: " Cup of Joe Podcast " } }), "Cup of Joe Podcast");
  assert.equal(podcastName({ title: "Provocations", vars: { Podcast: "provocations" } }), null);
  assert.equal(podcastName({ title: "Provocations", vars: {} }), null);
  assert.equal(podcastName({ title: "Provocations", vars: { Podcast: "  " } }), null);
});

test("email opens come in live, and never undo newer data", () => {
  const mails = [
    { k: "a", to: "a@x.co", by: "Asha", opens: 1, bounced: false },
    { k: "b", to: "b@x.co", by: "Ben", opens: 0, bounced: false },
  ];
  const lead = { id: "l", email: { sent: true, tracked: true, ...mailOpens(mails, false), replied: null, mails, at: 1000 } };
  assert.deepEqual(lead.email.openedBy, [{ by: "Asha", address: "a@x.co", opens: 1 }]);
  const live = (...list: MailPatch[]) => liveEmail(lead, new Map(list.map((p) => [p.k, p])));
  // Ben opens it: both named, most first
  const next = live({ k: "b", opens: 3, bounced: false, at: 2000 });
  assert.equal(next.email.opens, 4);
  assert.deepEqual(next.email.openedBy.map((o) => [o.by, o.opens]), [["Ben", 3], ["Asha", 1]]);
  // from before it was read, someone else's email, or no change: the same lead
  assert.equal(live({ k: "b", opens: 3, bounced: false, at: 900 }), lead);
  assert.equal(live({ k: "z", opens: 3, bounced: false, at: 2000 }), lead);
  assert.equal(live({ k: "a", opens: 1, bounced: false, at: 2000 }), lead);
  // an open taken back (one of us looking), and a bounce with nothing opened
  assert.equal(live({ k: "a", opens: 0, bounced: false, at: 2000 }).email.openedBy.length, 0);
  assert.equal(live({ k: "a", opens: 0, bounced: true, at: 2000 }).email.bounced, true);
});

test("a reply asked for on the move to Replied goes into the first free reply", () => {
  assert.deepEqual(replyVars({}, { who: " Dr Jane Kim ", on: "instagram", from: "@drjanekim", text: "" }), { "reply:who": "Dr Jane Kim", "reply:on": "instagram", "reply:from": "@drjanekim" });
  // one already written in: the next one
  assert.deepEqual(replyVars({ "reply:on": "email", "reply:text": "Sounds good" }, { who: "Sam", on: "linkedin" }), { "reply:who:2": "Sam", "reply:on:2": "linkedin" });
  // who and where are needed, and where is one of the platforms
  assert.equal(replyVars({}, { who: "", on: "email" }), null);
  assert.equal(replyVars({}, { who: "Sam", on: "fax" }), null);
});

test("a card shows the latest reply's who and where", () => {
  assert.equal(latestReply({}), null);
  assert.deepEqual(latestReply({ "reply:who": "Jane", "reply:on": "email", "reply:who:2": "Sam", "reply:on:2": "instagram", "reply:from:2": "@sam" }), { who: "Sam", on: "instagram", from: "@sam" });
  assert.deepEqual(latestReply({ "reply:on": "linkedin" }), { who: "", on: "linkedin", from: "" });
});

test("only a move into Replied from before it asks who replied", () => {
  const st = [
    { id: "a", name: "Ready to reach out" },
    { id: "d1", name: "Day 1" },
    { id: "d2", name: "Day 2" },
    { id: "dead", name: "Dead" },
    { id: "r", name: "Replied", role: "replied" },
    { id: "audit", name: "Audit sent" },
  ];
  assert.equal(asksWhoReplied(st, "d1", "r"), true);
  assert.equal(asksWhoReplied(st, "dead", "r"), true);
  assert.equal(asksWhoReplied(st, "audit", "r"), false);
  assert.equal(asksWhoReplied(st, "d1", "audit"), false);
  assert.equal(asksWhoReplied(st, "r", "r"), false);
});
