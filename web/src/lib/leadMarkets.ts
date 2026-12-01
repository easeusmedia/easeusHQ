import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.ts";
import { makeSheet, sameName } from "./leadSheet.ts";
import { tagNamed } from "./leadTags.ts";
import { uniqueSlug } from "./space.ts";

// A market (Podcast, Doctors, SaaS…: Abhishek, 1 Dec 2026) is two pages that
// go together: a Leadwell tab, where its leads are collected, and an outreach
// portal, whose boards are what they're reached out with (Core, Amplifier).
// They share an address (slug), given when they're made and never changed by
// a rename. Making either makes the other, renaming either renames both, and
// an empty one goes with the other. So a new market needs nothing else: its
// boards are what its leads are added for, and an approved lead goes to the
// first stage of its board, still with whoever has it.
type Db = Prisma.TransactionClient;
const BOARDS = { where: { kind: "board" }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, name: true } } satisfies Prisma.Space$childrenArgs;
const PAGE = { id: true, name: true, kind: true, parentId: true } as const;

// the outreach portal, with its boards, of a Leadwell tab (by its address)
export const portalOf = (teamId: string, slug: string) =>
  prisma.space.findFirst({ where: { teamId, slug, kind: "portal", leadBank: false }, orderBy: { createdAt: "asc" }, select: { ...PAGE, children: BOARDS } });
// and the Leadwell tab of a portal
export const tabOf = (teamId: string, slug: string) => prisma.space.findFirst({ where: { teamId, slug, kind: "board", parent: { leadBank: true } }, select: PAGE });

// the other page of a market, if this is one of the two
export async function pairOf(space: { id: string; teamId: string; kind: string; slug: string }): Promise<{ id: string; name: string; kind: string; parentId: string | null } | null> {
  if (space.kind === "portal") {
    const portal = await portalOf(space.teamId, space.slug);
    return portal?.id === space.id ? tabOf(space.teamId, space.slug) : null;
  }
  const tab = space.kind === "board" ? await tabOf(space.teamId, space.slug) : null;
  if (tab?.id !== space.id) return null;
  const portal = await portalOf(space.teamId, space.slug);
  return portal && { id: portal.id, name: portal.name, kind: portal.kind, parentId: portal.parentId };
}

// A new market's address, and whether its other page is still to be made:
// one already there by this name, on its own until now, is taken as it
export async function marketFor(teamId: string, making: "tab" | "portal", name: string): Promise<{ slug: string; other: "tab" | "portal" | null }> {
  const pages = await prisma.space.findMany({ where: { teamId, OR: [{ kind: "portal" }, { kind: "board", parent: { leadBank: true } }] }, select: { kind: true, name: true, slug: true, leadBank: true } });
  const of = (what: "tab" | "portal") => pages.filter((p) => (what === "tab" ? p.kind === "board" : p.kind === "portal" && !p.leadBank));
  const other = making === "tab" ? "portal" : "tab";
  const alone = of(other).find((p) => sameName(p.name, name) && !of(making).some((m) => m.slug === p.slug));
  return alone ? { slug: alone.slug, other: null } : { slug: uniqueSlug(name, pages.map((p) => p.slug)), other };
}

// That other page: a blank Leadwell tab, or a portal (no boards yet) beside
// the ones there are. Its id; null when there's nowhere for it.
export async function makeOther(tx: Db, what: "tab" | "portal", m: { teamId: string; name: string; slug: string; createdById: string }): Promise<string | null> {
  const parent =
    what === "tab"
      ? await tx.space.findFirst({ where: { teamId: m.teamId, kind: "portal", leadBank: true }, select: { id: true } })
      : ((await tx.space.findFirst({ where: { teamId: m.teamId, kind: "section", children: { some: { kind: "portal" } } }, orderBy: { sortOrder: "asc" }, select: { id: true } })) ??
        (await tx.space.findFirst({ where: { teamId: m.teamId, kind: "section" }, orderBy: { sortOrder: "asc" }, select: { id: true } })));
  if (!parent) return null;
  const last = await tx.space.aggregate({ where: { parentId: parent.id }, _max: { sortOrder: true } });
  const made = await tx.space.create({ data: { ...m, parentId: parent.id, kind: what === "tab" ? "board" : "portal", sortOrder: (last._max.sortOrder ?? 0) + 1 }, select: { id: true } });
  if (what === "tab") await makeSheet(tx, made.id);
  return made.id;
}

// A Leadwell lead's tags with the one for this board, and for no other of
// the market's (each board's tag is made the first time it's needed)
export async function offerTags(tx: Db, tabId: string, boards: { id: string; name: string }[], boardId: string, values: Record<string, unknown>): Promise<{ fieldId: string; tags: string[] } | null> {
  const board = boards.find((b) => b.id === boardId);
  const tag = board && (await tagNamed(tx, tabId, board.name));
  if (!tag) return null;
  const others = new Set(tag.field.options.filter((o) => boards.some((b) => sameName(b.name, o.name))).map((o) => o.id));
  const had = Array.isArray(values[tag.field.id]) ? (values[tag.field.id] as string[]) : [];
  return { fieldId: tag.field.id, tags: [...had.filter((t) => !others.has(t) && t !== tag.id), tag.id] };
}
