import { prisma } from "./prisma.ts";
import { channelPath } from "./channelCountry.ts";
import type { Contact } from "./space.ts";
import { isPlaceholder } from "./space.ts";
import { seesLead } from "./scope.ts";
import { contactTerms, haystack, linkTerms, parseQuery, searchLeads } from "./leadSearch.ts";
export { NEEDS_CONTACT, reachable } from "./space.ts";

// Duplicate leads (Abhishek, 28 Nov 2026: people adding leads for an
// incentive could add one that's already there): a lead's YouTube channel,
// or its Instagram page for a personal brand, is its own, so a lead whose
// channel or page is already on another lead anywhere in Sales (Leadwell's
// tabs, every outreach board, Dead leads) isn't added again, by hand, by an
// import or through the MCP; the lead already there is named instead.
// Matched on the address (a channel's @handle, /channel/ id, /c/ or /user/
// name; an Instagram username), however the link around it is written, and
// as a link of the lead's or a person's own YouTube or Instagram. And a lead
// needs a way to reach someone: a person with an email, phone or handle.

// "yt:@handle" or "ig:username", so a YouTube @abc and an Instagram abc stay apart
const decoded = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};
const urlOf = (v: string) => {
  try {
    return new URL(/^[a-z][\w+.-]*:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    return null;
  }
};
const hostOf = (u: URL) => u.hostname.toLowerCase().replace(/^(?:www|m)\./, "");
// first parts of a path that are the site's own pages, not someone's
const NOT_A_CHANNEL = new Set(["clip", "v", "browse", "podcasts", "premium", "t", "source", "m", "feed", "gaming", "account", "signin", "logout", "upload", "about", "trending", "results", "watch", "shorts", "playlist", "embed", "live", "hashtag", "redirect", "post", "channels", "kids", "music", "creators", "ads", "jobs", "s"]);
const NOT_A_PAGE = new Set(["p", "reel", "reels", "stories", "explore", "accounts", "tv", "s", "_u", "direct", "popular", "legal", "about", "developer", "web", "emails", "challenge", "privacy", "help", "api", "oauth", "login", "signup", "ar"]);

// a YouTube channel: as a link (only on youtube.com itself), or as a person's
// YouTube (bare: just a handle or name); a /c/ or /user/ name or an old
// youtube.com/name is taken as the same channel as its @handle
function youtube(raw: unknown, bare: boolean): string | null {
  if (typeof raw !== "string" || !raw.trim() || isPlaceholder(raw)) return null;
  const v = decoded(raw.trim());
  if (/youtube\.com/i.test(v)) {
    const u = urlOf(v);
    if (!u || hostOf(u) !== "youtube.com") return null;
  } else if (!bare && !/^UC[\w-]{22}$/.test(v)) return null;
  let path = channelPath(v, bare)?.toLowerCase();
  if (!path) return null;
  path = path.replace(/^(?:c|user)\//, "@");
  if (!path.startsWith("@") && !path.startsWith("channel/")) path = `@${path}`;
  const name = path.replace(/^@|^channel\//, "");
  return name && !NOT_A_CHANNEL.has(name) && !isPlaceholder(name) ? path : null;
}
// an Instagram page: as a link (only on instagram.com itself, @ or not), or as a person's handle
function instagram(raw: unknown, bare: boolean): string | null {
  if (typeof raw !== "string" || !raw.trim() || isPlaceholder(raw)) return null;
  const v = decoded(raw.trim());
  let name: string | undefined;
  if (/instagram\.com/i.test(v)) {
    const u = urlOf(v);
    if (!u || hostOf(u) !== "instagram.com") return null;
    name = u.pathname.split("/").filter(Boolean)[0];
  } else if (bare) name = v.match(/^@?([\w.]+)$/)?.[1];
  name = name?.replace(/^@/, "").toLowerCase();
  return name && /^[\w.]{1,30}$/.test(name) && !NOT_A_PAGE.has(name) && !isPlaceholder(name) ? name : null;
}
const keyed = (pairs: [string, string | null | undefined][]) => [...new Set(pairs.flatMap(([kind, v]) => (v ? [`${kind}:${v}`] : [])))];

// the YouTube channels and Instagram pages a lead names: in its links, or as a person's
export function channelsIn(links: { url?: unknown }[], contacts: Contact[]): string[] {
  const theirs = contacts.flatMap((c) => c?.channels ?? []);
  return keyed([
    ...links.flatMap((l): [string, string | null | undefined][] => [["yt", youtube(l?.url, false)], ["ig", instagram(l?.url, false)]]),
    ...theirs.filter((ch) => ch?.kind === "youtube").map((ch): [string, string | null | undefined] => ["yt", youtube(ch.value, true)]),
    ...theirs.filter((ch) => ch?.kind === "instagram").map((ch): [string, string | null | undefined] => ["ig", instagram(ch.value, true)]),
  ]);
}
// what a key is, in words
export const linkKind = (key: string) => (key.startsWith("ig:") ? "Instagram page" : "YouTube channel");

// the same, from a stored lead's values, whatever its properties are called:
// a list of links ({ url }) or of people ({ channels })
export function channelsOfValues(values: unknown): string[] {
  if (!values || typeof values !== "object") return [];
  const lists = Object.values(values as Record<string, unknown>).filter(Array.isArray) as unknown[][];
  const objects = (l: unknown[]) => l.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  return channelsIn(
    lists.flatMap((l) => objects(l).filter((x) => "url" in x)),
    lists.flatMap((l) => objects(l).filter((x) => Array.isArray(x.channels))) as Contact[],
  );
}

// who's asking: Level 1 sees everyone's leads, the rest theirs (lib/scope seesLead)
type Asker = { id: string; role: string; email?: string | null };

// The lead already there, as the warning names it. Someone else's (hidden:
// Abhishek, 1 Dec 2026) says only its name and that it's taken: never whose,
// where or how it's going.
export type SameLead = {
  id: string;
  title: string;
  hidden: boolean;
  // theirs: they have it
  mine: boolean;
  // Leadwell › Podcast, and the stage it's in there (Dead leads among them)
  where: string;
  stage: string;
  addedBy: string;
  addedOn: string;
  assignedTo: string | null;
  // to open it
  href: string;
};

const likeSafe = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// The Sales leads already holding any of these channels (but `except`), as the asker may know them
export async function sameChannel(channels: string[], asker: Asker, except?: string): Promise<SameLead[]> {
  // ponytail: a one- or two-letter name isn't looked up (it would read every Sales lead); a rare Instagram name that short goes unchecked
  const bare = (k: string) => k.replace(/^(?:yt|ig):/, "").replace(/^@|^channel\//, "");
  const keys = new Set(channels.map((c) => c.toLowerCase()).filter((k) => bare(k).length >= 3));
  if (!keys.size) return [];
  const team = await prisma.team.findUnique({ where: { slug: "sales" }, select: { id: true, slug: true } });
  if (!team) return [];
  // a cheap pass on the text first (the channel's name somewhere in the
  // lead), then each one read properly
  const names = [...keys].map((k) => `%${likeSafe(bare(k))}%`);
  const rows = await prisma.$queryRaw<{ id: string; values: unknown }[]>`
    SELECT l.id, l.values FROM "Lead" l JOIN "Space" s ON s.id = l."boardId"
    WHERE s."teamId" = ${team.id} AND lower(l.values::text) LIKE ANY(${names}::text[])`;
  const ids = rows.filter((r) => r.id !== except && channelsOfValues(r.values).some((k) => keys.has(k))).map((r) => r.id);
  return known(ids.slice(0, 10), team, asker);
}

// These leads as the asker may know them, oldest first
async function known(ids: string[], team: { id: string; slug: string }, asker: Asker): Promise<SameLead[]> {
  if (!ids.length) return [];
  const [leads, spaces] = await Promise.all([
    prisma.lead.findMany({
      where: { id: { in: ids } },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, createdAt: true, boardId: true, assignedToId: true, board: { select: { team: { select: { slug: true } } } }, stage: { select: { name: true } }, createdBy: { select: { name: true } }, assignedTo: { select: { name: true } } },
    }),
    prisma.space.findMany({ where: { teamId: team.id }, select: { id: true, name: true, slug: true, parentId: true } }),
  ]);
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const chain = (id: string) => {
    const out: { name: string; slug: string }[] = [];
    for (let s = byId.get(id); s; s = s.parentId ? byId.get(s.parentId) : undefined) out.unshift(s);
    return out;
  };
  return leads.map((l) => {
    if (!seesLead(asker, l)) return { id: "", title: l.title, hidden: true, mine: false, where: "", stage: "", addedBy: "", addedOn: "", assignedTo: null, href: "" };
    const up = chain(l.boardId);
    const board = up.pop();
    return {
      id: l.id,
      title: l.title,
      hidden: false,
      mine: l.assignedToId === asker.id,
      where: [...up, ...(board ? [board] : [])].map((s) => s.name).join(" › "),
      stage: l.stage.name,
      addedBy: l.createdBy.name,
      addedOn: l.createdAt.toISOString(),
      assignedTo: l.assignedTo?.name ?? null,
      href: `/org/${team.slug}/${up.map((s) => s.slug).join("/")}?board=${board?.slug ?? ""}&lead=${l.id}`,
    };
  });
}

// Leadwell's search (Abhishek, 1 Dec 2026): before adding a lead they look
// for its channel's name, and are told if it's already registered anywhere
// in Sales (every Leadwell tab, every outreach board, Dead leads too), by
// them or by someone else. By what a channel goes by only: the lead's name,
// its podcast's, its links and its people's YouTube and Instagram, never
// anyone's email, number or notes. At least three letters, five answers.
export async function registered(input: string, asker: Asker): Promise<SameLead[]> {
  const q = parseQuery(input.slice(0, 300));
  if (!q || q.compact.length < 3) return [];
  const team = await prisma.team.findUnique({ where: { slug: "sales" }, select: { id: true, slug: true } });
  if (!team) return [];
  // the database finds the leads with these words (or them run together)
  // somewhere, so only those few are read; then the app's own search decides
  const words = q.tokens.map((t) => `%${likeSafe(t)}%`);
  const together = `%${likeSafe(q.compact)}%`;
  type Row = { id: string; title: string; podcast: string | null; values: unknown };
  const near = await prisma.$queryRaw<Row[]>`
    SELECT l.id, l.title, l.vars->>'Podcast' AS podcast, l.values FROM "Lead" l JOIN "Space" s ON s.id = l."boardId"
    WHERE s."teamId" = ${team.id} AND (
      lower(concat_ws(' ', l.title, l.vars->>'Podcast', l.values::text)) LIKE ALL(${words}::text[])
      OR regexp_replace(lower(concat_ws('', l.title, l.vars->>'Podcast')), '[^a-z0-9]+', '', 'g') LIKE ${together}
      OR regexp_replace(lower(l.values::text), '[^a-z0-9]+', '', 'g') LIKE ${together})
    LIMIT 200`;
  const goesBy = (r: Row) => {
    const lists = Object.values((r.values ?? {}) as Record<string, unknown>).filter(Array.isArray).flat().filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
    const links = lists.filter((x) => typeof x.url === "string").map((x) => ({ label: "", url: x.url as string }));
    const people = lists.filter((x) => Array.isArray(x.channels)).map((x) => ({ id: "", name: "", role: "", channels: (x.channels as Contact["channels"]).filter((c) => c?.kind === "youtube" || c?.kind === "instagram") }));
    return haystack([r.title, r.podcast, ...linkTerms(links), ...contactTerms(people)]);
  };
  let hits = searchLeads(near, goesBy, input);
  // none: an accent or a typo in the name; every name, and only the names, is read
  if (!hits.length) {
    const names = await prisma.$queryRaw<Row[]>`
      SELECT l.id, l.title, l.vars->>'Podcast' AS podcast, '{}'::jsonb AS values FROM "Lead" l JOIN "Space" s ON s.id = l."boardId" WHERE s."teamId" = ${team.id}`;
    hits = searchLeads(names, goesBy, input);
  }
  const order = hits.slice(0, 5).map((h) => h.id);
  // hidden ones carry no id, so each is asked for on its own, to keep the best match first
  return (await Promise.all(order.map((id) => known([id], team, asker)))).flat();
}

// One line saying which lead it is, for an error or the MCP
export function sameLine(s: SameLead): string {
  if (s.hidden) return `"${s.title}" is already registered to someone else`;
  const on = new Date(s.addedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
  return `"${s.title}" in ${s.where} (${s.stage}), added by ${s.addedBy} on ${on}${s.assignedTo ? `, with ${s.assignedTo}` : ""}`;
}

// Two adds at once with the same channel take turns: whoever adds a Sales
// lead holds this lock in its transaction and checks again inside it
export const takeTurns = (tx: { $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sales-lead-channels'))`;
export class AlreadyThere extends Error {
  same: SameLead[];
  constructor(same: SameLead[]) {
    super("already in Easeus HQ");
    this.same = same;
  }
}
