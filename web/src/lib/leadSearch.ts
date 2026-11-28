import { handleOf, type Contact, type LinkValue } from "./space.ts";

// One search for every list of leads in Sales: the outreach boards, the
// Leads tabs and Claude's find_leads (Abhishek, 28 Nov 2026: "sometimes we
// just remember the name, the podcast name, the channel name, the YouTube
// link, or the person's Instagram handle"). A lead is found by anything it's
// known by; every word typed has to be on it somewhere, in any order; a link
// pasted whole finds it by the handle it points to ("@SquigglyCareers");
// words run together find it too ("squigglycareers"). Nothing found: a
// word one letter off still finds it (a typo).

type Field = { id: string; kind: string; options?: { id: string; name: string }[] };

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const wordsOf = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const compactOf = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, "");

// a person's name, role and every email, number and handle
export const contactTerms = (people: Contact[]) => people.flatMap((p) => [p.name, p.role, ...(p.channels ?? []).map((c) => c.value)]);
export const linkTerms = (links: LinkValue[]) => links.flatMap((l) => [l.label, l.url]);

// everything a lead is known by: its name, the show's name and its other
// fill-ins (not the replies pasted in, nor the parked day), and every property
export function leadTerms(lead: { title: string; values: Record<string, unknown>; vars?: Record<string, unknown> | null; notes?: string | null }, fields: Field[]): string[] {
  const terms: string[] = [lead.title, lead.notes ?? ""];
  for (const [k, v] of Object.entries(lead.vars ?? {})) if (typeof v === "string" && !/^(reply|parked):/.test(k)) terms.push(v);
  for (const f of fields) {
    const v = lead.values?.[f.id];
    if (v == null) continue;
    if (f.kind === "contacts" && Array.isArray(v)) terms.push(...contactTerms(v as Contact[]));
    else if (f.kind === "links" && Array.isArray(v)) terms.push(...linkTerms(v as LinkValue[]));
    else if ((f.kind === "select" || f.kind === "multi") && Array.isArray(v)) terms.push(...(v as string[]).map((id) => f.options?.find((o) => o.id === id)?.name ?? ""));
    else if (f.kind === "count" && typeof v === "object") terms.push(String((v as { n?: unknown }).n ?? ""), String((v as { remark?: unknown }).remark ?? ""));
    else if (typeof v === "string" || typeof v === "number") terms.push(String(v));
  }
  return terms;
}

export type Haystack = { text: string; compact: string; words: string[] };
// a link also as its handle ("youtube.com/@x" is @x too), so it's found either way
export function haystack(terms: (string | null | undefined)[]): Haystack {
  const all = terms.flatMap((t) => (t?.trim() ? [t, ...(/[./@:]/.test(t) ? [handleOf(t) ?? ""] : [])] : []));
  const text = wordsOf(all.join(" "));
  return { text: ` ${text} `, compact: compactOf(all.join(" ")), words: [...new Set(text.split(" "))] };
}

export type Query = { tokens: string[]; compact: string };
// what's typed; a link pasted whole, by its handle, else the last part of its address
export function parseQuery(input: string): Query | null {
  const t = input.trim();
  if (!t) return null;
  const link = !/\s/.test(t) && /^(https?:\/\/|www\.)|^[\w-]+(\.[\w-]+)+\//i.test(t);
  const base = link ? (handleOf(t) ?? t.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() ?? t) : t;
  const tokens = wordsOf(base).split(" ").filter(Boolean);
  return tokens.length ? { tokens, compact: compactOf(base) } : null;
}

// one letter typed wrong, left out, added, or two swapped
function oneOff(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
const near = (token: string, words: string[]) => token.length >= 4 && words.some((w) => oneOff(token, w) || (w.length > token.length && oneOff(token, w.slice(0, token.length))));

// how well a lead fits: the words together as typed (3), run together (2),
// each somewhere on it (1), not at all (0)
const fit = (h: Haystack, q: Query) =>
  h.text.includes(` ${q.tokens.join(" ")}`) ? 3 : q.compact.length >= 3 && h.compact.includes(q.compact) ? 2 : q.tokens.every((t) => h.text.includes(t)) ? 1 : 0;
const foundNear = (h: Haystack, q: Query) => q.tokens.every((t) => h.text.includes(t) || near(t, h.words));

// the items a search finds, the best fits first ("buy-in podcast" puts The
// Buy-In Podcast before every other podcast with "in"), else in their own
// order; with none exact, the ones a typo away. No search: all of them.
export function searchLeads<T>(items: T[], hay: (item: T) => Haystack, input: string): T[] {
  const q = parseQuery(input);
  if (!q) return items;
  const exact = items
    .map((item, n) => ({ item, n, s: fit(hay(item), q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.n - b.n)
    .map((x) => x.item);
  return exact.length ? exact : items.filter((i) => foundNear(hay(i), q));
}

// A lead in one short line for Claude to read (the search box's Ask AI): its
// terms, each link as its handle, each once, clipped
export function leadLine(terms: (string | null | undefined)[], most = 300): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const t of terms) {
    const v = t?.trim();
    if (!v) continue;
    const short = /^(https?:\/\/|www\.)/i.test(v) ? (handleOf(v) ?? v.replace(/^[a-z]+:\/\/(www\.)?/i, "")) : v.replace(/\s+/g, " ");
    const k = short.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    parts.push(short);
  }
  const line = parts.join(" · ");
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
}
