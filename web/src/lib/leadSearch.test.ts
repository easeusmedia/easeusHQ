import { test } from "node:test";
import assert from "node:assert/strict";
import { haystack, leadLine, leadTerms, parseQuery, searchLeads } from "./leadSearch.ts";

const fields = [
  { id: "c", kind: "contacts" },
  { id: "l", kind: "links" },
  { id: "country", kind: "select", options: [{ id: "uk", name: "UK" }] },
];
const lead = (title: string, values: Record<string, unknown>, vars: Record<string, string> = {}) => ({ title, values, vars });
const leads = [
  lead(
    "Squiggly Careers",
    {
      c: [{ id: "p1", name: "Helen Tupper", role: "Co-host", channels: [{ kind: "email", value: "helen@squiggly.co.uk" }, { kind: "instagram", value: "https://www.instagram.com/helentupper/" }] }],
      l: [{ label: "", url: "https://www.youtube.com/@SquigglyCareers" }],
      country: ["uk"],
    },
    { Podcast: "Squiggly Careers Podcast", "reply:text": "Thanks but no thanks" },
  ),
  lead("Dayshape", { l: [{ label: "", url: "youtube.com/@dayshape" }] }, { Podcast: "Resource Revolution Podcast" }),
  lead("Citizen Marketing", {}, { Podcast: "Cup of Joe Podcast" }),
];
const find = (q: string) => searchLeads(leads, (l) => haystack(leadTerms(l, fields)), q).map((l) => l.title);

test("a lead is found by anything it's known by", () => {
  assert.deepEqual(find("squiggly"), ["Squiggly Careers"]);
  // the show's name, not the channel's
  assert.deepEqual(find("resource revolution"), ["Dayshape"]);
  assert.deepEqual(find("cup of joe"), ["Citizen Marketing"]);
  // a person, their role, their email, their Instagram handle with or without @
  assert.deepEqual(find("Helen"), ["Squiggly Careers"]);
  assert.deepEqual(find("tupper helen"), ["Squiggly Careers"]);
  assert.deepEqual(find("helen@squiggly.co.uk"), ["Squiggly Careers"]);
  assert.deepEqual(find("@helentupper"), ["Squiggly Careers"]);
  assert.deepEqual(find("helentupper"), ["Squiggly Careers"]);
  // the channel's handle, a pasted link to it (any form), words run together
  assert.deepEqual(find("@SquigglyCareers"), ["Squiggly Careers"]);
  assert.deepEqual(find("https://youtube.com/@SquigglyCareers/videos"), ["Squiggly Careers"]);
  assert.deepEqual(find("www.youtube.com/@dayshape"), ["Dayshape"]);
  assert.deepEqual(find("https://instagram.com/helentupper?igsh=abc"), ["Squiggly Careers"]);
  assert.deepEqual(find("citizenmarketing"), ["Citizen Marketing"]);
  // its country
  assert.deepEqual(find("UK"), ["Squiggly Careers"]);
  // every word has to be there: "podcast" alone is on all three
  assert.deepEqual(find("podcast"), ["Squiggly Careers", "Dayshape", "Citizen Marketing"]);
  assert.deepEqual(find("podcast joe"), ["Citizen Marketing"]);
  // the words together as typed come first
  assert.deepEqual(find("revolution podcast"), ["Dayshape"]);
  assert.deepEqual(find("careers podcast")[0], "Squiggly Careers");
  // a reply pasted in isn't searched
  assert.deepEqual(find("thanks"), []);
  // nothing typed: all of them
  assert.equal(find("  ").length, 3);
});

test("a typo still finds it, when nothing matches exactly", () => {
  assert.deepEqual(find("squigly"), ["Squiggly Careers"]);
  assert.deepEqual(find("sqiuggly"), ["Squiggly Careers"]);
  assert.deepEqual(find("dayshap"), ["Dayshape"]);
  assert.deepEqual(find("revolutoin"), ["Dayshape"]);
  // short words aren't guessed at
  assert.deepEqual(find("jeo"), []);
});

test("a pasted link is searched by what it points to", () => {
  assert.deepEqual(parseQuery("https://www.youtube.com/@SquigglyCareers")?.tokens, ["squigglycareers"]);
  assert.deepEqual(parseQuery("youtube.com/channel/UCabc123/")?.tokens, ["ucabc123"]);
  assert.equal(parseQuery(""), null);
});

test("a lead in one short line for Ask AI: links as handles, each once", () => {
  assert.equal(leadLine(["Squiggly Careers", "https://www.youtube.com/@SquigglyCareers", "squiggly careers", "  ", "https://squiggly.co.uk/about"]), "Squiggly Careers · @SquigglyCareers · squiggly.co.uk");
  assert.equal(leadLine(["a".repeat(400)], 10).length, 10);
});
