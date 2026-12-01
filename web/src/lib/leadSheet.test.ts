import { test } from "node:test";
import assert from "node:assert/strict";
import { arrange, channelOf, channelsIn, columnOf, movedValues, shownAs, passesSheetFilter, NO_FILTER, offerFor, offerNames, offersOf, tabTag, withoutOffers, type SheetLead } from "./leadSheet.ts";

test("a pasted detail is told by what it is", () => {
  assert.deepEqual(channelOf("mehta@clinic.in"), { kind: "email", value: "mehta@clinic.in" });
  assert.deepEqual(channelOf("mailto:a@b.co"), { kind: "email", value: "a@b.co" });
  assert.deepEqual(channelOf("+91 98765 43210"), { kind: "phone", value: "+91 98765 43210" });
  assert.equal(channelOf("instagram.com/drmehta")?.kind, "instagram");
  assert.equal(channelOf("https://www.linkedin.com/in/drmehta/")?.kind, "linkedin");
  assert.equal(channelOf("https://twitter.com/drmehta")?.kind, "x");
  assert.equal(channelOf("youtu.be/abc")?.kind, "youtube");
  assert.equal(channelOf("@drmehta")?.kind, "instagram");
  assert.equal(channelOf("drmehta.com")?.value, "https://drmehta.com");
  assert.equal(channelOf("hello there"), null);
  assert.equal(channelOf("2026"), null);
});

test("Facebook and websites both keep the outreach boards' kind, in their own columns", () => {
  const fb = channelOf("https://m.facebook.com/drmehta")!;
  assert.equal(fb.kind, "other");
  assert.equal(columnOf(fb), "facebook");
  assert.equal(columnOf(channelOf("fb.me/drmehta")!), "facebook");
  assert.equal(columnOf(channelOf("drmehta.com")!), "website");
  assert.equal(columnOf({ kind: "email", value: "a@b.co" }), "email");
});

test("a paste of several is split, once each, keeping what wasn't understood", () => {
  const { found, left } = channelsIn("instagram.com/drmehta, mehta@clinic.in\n+91 98765 43210  drmehta.com nonsense mehta@clinic.in");
  assert.deepEqual(
    found.map((c) => c.kind),
    ["instagram", "email", "phone", "other"],
  );
  assert.deepEqual(left, ["nonsense"]);
});

test("digits inside a link or an address stay part of it", () => {
  for (const v of [
    "rahul9876543210@gmail.com",
    "rahul.9876543210@gmail.com",
    "https://www.linkedin.com/in/john-doe-123456789/",
    "https://www.linkedin.com/in/priya-sharma-8b1234567/",
    "facebook.com/profile.php?id=100012345678901",
    "wa.me/919876543210",
    "https://www.google.com/maps/place/Clinic/@19.0759837,72.8776559,15z",
    "https://blog.com/2024-05-12/post",
    "https://youtube.com/watch?v=abc&t=1234567",
  ]) {
    const { found, left } = channelsIn(v);
    assert.equal(found.length, 1, v);
    assert.notEqual(found[0].kind, "phone", v);
    assert.ok(found[0].value.endsWith(v.replace(/^https:\/\//, "")), v);
    assert.deepEqual(left, [], v);
  }
  assert.deepEqual(channelsIn("(555) 123-4567"), { found: [{ kind: "phone", value: "(555) 123-4567" }], left: [] });
  assert.deepEqual(channelsIn("a@b.com,c@d.com").found.map((c) => c.value), ["a@b.com", "c@d.com"]);
});

test("a cell reads a page by its handle", () => {
  assert.equal(shownAs({ kind: "instagram", value: "https://instagram.com/drmehta/" }), "@drmehta");
  assert.equal(shownAs({ kind: "linkedin", value: "https://www.linkedin.com/in/drmehta/" }), "in/drmehta");
  assert.equal(shownAs({ kind: "other", value: "https://www.facebook.com/drmehta" }), "drmehta");
  assert.equal(shownAs({ kind: "other", value: "https://www.facebook.com/share/1Bx7yZ3kQ9/" }), "facebook.com/share/1Bx7yZ3kQ9");
  assert.equal(shownAs({ kind: "other", value: "https://www.facebook.com/people/Dr-Mehta/100012345/" }), "Dr-Mehta");
  assert.equal(shownAs({ kind: "other", value: "https://drmehta.com/about/" }), "drmehta.com/about");
  assert.equal(shownAs({ kind: "phone", value: "+91 98765 43210" }), "+91 98765 43210");
});

test("moved on, each property lands on the one there with its name, and nothing is lost", () => {
  const person = { id: "1", name: "Dr Mehta", role: "Founder", channels: [{ kind: "email" as const, value: "m@c.in" }] };
  const links = [{ label: "", url: "https://drmehta.com" }];
  // a Leads tab to an outreach board: people and links onto that board's own
  const sheet = [
    { id: "c", name: "Contacts", kind: "contacts" },
    { id: "l", name: "Links", kind: "links" },
  ];
  assert.deepEqual(movedValues({ fields: sheet, values: { c: [person], l: links }, notes: "Good fit" }, [{ id: "pc", name: "Contacts", kind: "contacts" }, { id: "pl", name: "Podcast links", kind: "links" }]), {
    values: { pc: [person], pl: links },
    notes: "Good fit",
  });
  // one outreach board to another: a tag by its name; one with no place there goes to the notes
  const from = [
    { id: "t", name: "Trailer", kind: "select", options: [{ id: "y", name: "Yes" }] },
    { id: "s", name: "Subscribers", kind: "text" },
  ];
  const to = [{ id: "t2", name: "trailer", kind: "select", options: [{ id: "y2", name: "yes" }] }];
  assert.deepEqual(movedValues({ fields: from, values: { t: ["y"], s: "12K" }, notes: "" }, to), { values: { t2: ["y2"] }, notes: "Subscribers: 12K" });
  // no links property there: they go to the notes
  assert.equal(movedValues({ fields: sheet, values: { l: links }, notes: "" }, [{ id: "pc", name: "Contacts", kind: "contacts" }]).notes, "Links: https://drmehta.com");
});

test("columns keep the order they were dragged into", () => {
  const keys = ["contact", "email", "phone", "x", "notes"];
  assert.deepEqual(arrange(keys, []), keys);
  // X is new to the tab: after Phone, where it sits by default; a gone column drops out
  assert.deepEqual(arrange(keys, ["notes", "phone", "contact", "email", "youtube"]), ["notes", "phone", "x", "contact", "email"]);
  // a new first column stays first
  assert.deepEqual(arrange(["a", "b"], ["b"]), ["a", "b"]);
});

test("Leadwell's filter: when it was added, who added it, what it can be reached on", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");
  const lead = (hoursAgo: number, by: string, channels: { kind: "email" | "phone" | "instagram"; value: string }[], links: string[] = []): SheetLead => ({
    id: `${hoursAgo}${by}`,
    title: "X",
    contacts: [{ id: "c1", name: "A", role: "", channels }],
    links: links.map((url) => ({ label: "", url })),
    notes: "",
    createdBy: { id: by, name: by },
    createdAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
    editedByName: null,
    editedAt: null,
    dead: false,
    picture: null,
    tags: [],
  });
  const a = lead(2, "u1", [{ kind: "email", value: "a@b.co" }]);
  const b = lead(30, "u2", [{ kind: "phone", value: "+91 98765 43210" }], ["https://instagram.com/show"]);
  const c = lead(24 * 20, "u1", []);
  const pass = (f: Partial<typeof NO_FILTER>) => [a, b, c].filter((l) => passesSheetFilter(l, { ...NO_FILTER, ...f }, now)).map((l) => l.id);
  assert.deepEqual(pass({}), [a.id, b.id, c.id]);
  assert.deepEqual(pass({ added: "day" }), [a.id]);
  assert.deepEqual(pass({ added: "week" }), [a.id, b.id]);
  assert.deepEqual(pass({ by: ["u1"] }), [a.id, c.id]);
  // the lead's own Instagram page counts
  assert.deepEqual(pass({ has: ["instagram"] }), [b.id]);
  assert.deepEqual(pass({ has: ["phone", "instagram"], by: ["u2"] }), [b.id]);
  assert.deepEqual(pass({ has: ["email", "phone"] }), []);
  // tags: any of those picked
  const tagged = { ...a, tags: ["t1"] };
  assert.equal(passesSheetFilter(tagged, { ...NO_FILTER, tags: ["t1", "t2"] }, now), true);
  assert.equal(passesSheetFilter(b, { ...NO_FILTER, tags: ["t1"] }, now), false);
});

test("a Leads tab's own tag: the core database Core, the amplifier one Amplifier", () => {
  assert.equal(tabTag("POD-CORE"), "Core");
  assert.equal(tabTag("POD-AMP"), "Amplifier");
  assert.equal(tabTag("Amplifier"), "Amplifier");
  assert.equal(tabTag("Podcast"), null);
  assert.equal(tabTag("Champions"), null);
  assert.equal(tabTag("Scorecard"), null);
});

test("a market's boards are what its leads are for, whatever the market", () => {
  const boards = [{ id: "b1", name: "Core" }, { id: "b2", name: "Amplifier" }, { id: "b3", name: "Enterprise" }];
  const tags = [{ id: "t-core", name: " core ", color: "yellow" }, { id: "t-vip", name: "VIP", color: "red" }];
  const offers = offersOf(boards, tags);
  // Core has a tag already; the others' are made when a lead first needs them
  assert.deepEqual(offers.map((o) => [o.id, o.tag, o.color]), [["b1", "t-core", "yellow"], ["b2", null, "green"], ["b3", null, "blue"]]);
  assert.equal(offerFor(["t-vip", "t-core"], offers)?.id, "b1");
  // none chosen, or two: it has to be asked
  assert.equal(offerFor(["t-vip"], offers), null);
  const both = offersOf(boards, [...tags, { id: "t-amp", name: "Amplifier", color: "green" }]);
  assert.equal(offerFor(["t-core", "t-amp"], both), null);
  // a market with one board has nothing to choose, and one with none nowhere to go
  assert.equal(offerFor([], offersOf([boards[2]], tags))?.id, "b3");
  assert.equal(offerFor(["t-core"], []), null);
  assert.equal(offerNames(boards), "Core, Amplifier or Enterprise");
  assert.equal(offerNames(boards.slice(0, 2)), "Core or Amplifier");
});

test("leaving Leadwell, only the board's tag is dropped", () => {
  const fields = [{ id: "f", name: "Tags", kind: "multi", options: [{ id: "t-core", name: "Core" }, { id: "t-vip", name: "VIP" }] }, { id: "n", name: "Other", kind: "text" }];
  assert.deepEqual(withoutOffers(fields, { f: ["t-core", "t-vip"], n: "x" }, [{ name: "Core" }, { name: "Amplifier" }]), { f: ["t-vip"], n: "x" });
  assert.deepEqual(withoutOffers(fields, { n: "x" }, [{ name: "Core" }]), { n: "x" });
});
