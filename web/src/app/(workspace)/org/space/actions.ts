"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getViewer, viaClaude } from "@/lib/viewer";
import { withUndo } from "@/lib/undo";
import { moveToReplied, undoReplied } from "@/lib/leadMoves";
import { withTabTag } from "@/lib/leadTags";
import { makeOther, marketFor, offerTags, pairOf, portalOf, tabOf } from "@/lib/leadMarkets";
import { dayOf as istDay } from "@/lib/editorKpi";
import { addsPages, addsStages, buildsDepartment, DEPT, editsTemplates, isFounder, leadWhere, seesLead, setsUp, worksDepartment, type OwnedLead } from "@/lib/scope";
import { AlreadyThere, channelsIn, channelsOfValues, linkKind, NEEDS_CONTACT, reachable, registered, sameChannel, sameLine, takeTurns, type SameLead } from "@/lib/leadDupes";
import {
  AFTER,
  REPLY_KEY,
  roleOf,
  CHILD_OF,
  cleanValue,
  COLOR_NAMES,
  isColor,
  isFieldKind,
  leadVars,
  MARKED,
  MESSAGE_CHANNELS,
  moveNeedsReason,
  keepDay,
  PLATFORM_NAME,
  uniqueSlug,
  type FieldData,
  type LeadEventData,
  type MessageData,
  type SentData,
  type OptionData,
  type Prepared,
  type SpaceKind,
  type StageData,
  MARK_KINDS,
  readMarks,
  NO_CONTACT,
  type MarkChange,
  approvalKeys,
  approvalsMissing,
  dayOf,
  needsApprovals,
  emailStarts,
  leadPeople,
  stampEmails,
  type Contact,
  PAGE_PINS,
  unapprovedText,
  type Approval,
  type Opener,
  replyVars,
  isReplied,
  type Platform,
  type ReplyInput,
} from "@/lib/space";
import { DEAD_STAGE, makeSheet, movedValues, offerFor, offerNames, offersOf, sameName, SHEET_STAGE, TAGS, withoutOffers } from "@/lib/leadSheet";
import { leadLine, leadTerms } from "@/lib/leadSearch";
import { callClaude, HAIKU } from "@/lib/ai";

// A department's pages: sections, portals, boards, and the leads on them.
// Every action re-reads who's asking (never trusting the client), checks
// they work in the department (or, to change its structure, lead it), and
// returns { error } rather than throwing: production hides thrown messages.

type Done = { error?: string };
// founder: Level 1, who sees and hands out everyone's leads (lib/scope seesLead)
type Who = { id: string; name: string; role: string; email: string; canBuild: boolean; founder: boolean };

const SESSION_ENDED = "Your session has ended. Please sign in again.";
const NO_ACCESS = "You don't have access to this department.";
const NO_LEAD = "That lead no longer exists.";
const BUILDERS_ONLY = "Only Level 1 and Admin & Technical's Level 2 can rename, add or delete these.";
const TEMPLATE_EDITORS_ONLY = "Only Level 1, Sales' Level 2 and Admin & Technical's Level 2 can change the templates.";
// who may write and change a board's templates (lib/scope editsTemplates)
async function templateEditor(teamId: string): Promise<{ error: string } | null> {
  const who = await whoFor(teamId);
  if ("error" in who) return who;
  const viewer = await getViewer();
  return viewer && editsTemplates(viewer, teamId) ? null : { error: TEMPLATE_EDITORS_ONLY };
}

// The asker, if they may work in (or, with build, change) this department
async function whoFor(teamId: string, build = false): Promise<Who | { error: string }> {
  const viewer = await getViewer();
  if (!viewer) return { error: SESSION_ENDED };
  if (!worksDepartment(viewer, teamId)) return { error: NO_ACCESS };
  const canBuild = buildsDepartment(viewer, teamId) || viaClaude();
  if (build && !canBuild) return { error: BUILDERS_ONLY };
  return { id: viewer.id, name: viewer.name, role: viewer.role, email: viewer.email, canBuild, founder: isFounder(viewer) };
}
// The same, for a lead: one they can't see isn't there for them (lib/scope seesLead)
async function whoForLead(lead: OwnedLead & { board: { teamId: string } }): Promise<Who | { error: string }> {
  const who = await whoFor(lead.board.teamId);
  return "error" in who || seesLead(who, lead) ? who : { error: NO_LEAD };
}
// Level 1 looking as someone (View as) is told what that person would be, by
// the checks that only read: whose page it is comes with them. Nobody else
// can ask as anyone but themselves, and anything saved is still Level 1's.
async function askerOf(who: Who, viewerId?: string): Promise<{ id: string; role: string; email: string }> {
  const them = who.founder && viewerId && viewerId !== who.id ? await prisma.user.findUnique({ where: { id: viewerId }, select: { id: true, role: true, email: true } }) : null;
  return them ?? who;
}
// what that needs of a lead's board
const OWNED = { teamId: true, team: { select: { slug: true } } } as const;

const isSales = async (teamId: string) => (await prisma.team.findUnique({ where: { id: teamId }, select: { slug: true } }))?.slug === DEPT.sales;

const failed = (err: unknown, fallback: string): Done => {
  console.error(err);
  return { error: fallback };
};

function cleanName(name: string, what = "a name"): string | { error: string } {
  const n = (name ?? "").trim().replace(/\s+/g, " ");
  if (!n) return { error: `Give it ${what}.` };
  if (n.length > 120) return { error: "That name is too long." };
  return n;
}
function cleanReason(reason: string): string | { error: string } {
  const r = (reason ?? "").trim();
  if (!r) return { error: "Say why first." };
  return r.slice(0, 2000);
}

// the sidebar and every page under the department show names
const refreshTree = () => revalidatePath("/org", "layout");

async function spaceOf(id: string) {
  return prisma.space.findUnique({ where: { id }, select: { id: true, teamId: true, parentId: true, kind: true, name: true, slug: true } });
}
async function boardOfStage(id: string) {
  return prisma.boardStage.findUnique({ where: { id }, select: { id: true, name: true, color: true, role: true, sortOrder: true, boardId: true, board: { select: { teamId: true, name: true } } } });
}
async function boardOfField(id: string) {
  return prisma.boardField.findUnique({
    where: { id },
    select: { id: true, name: true, kind: true, boardId: true, onCard: true, required: true, sortOrder: true, board: { select: { teamId: true } }, options: { select: { id: true, name: true, color: true, sortOrder: true }, orderBy: { sortOrder: "asc" } } },
  });
}
async function leadWithBoard(id: string) {
  return prisma.lead.findUnique({
    where: { id },
    select: { id: true, title: true, boardId: true, stageId: true, assignedToId: true, values: true, board: { select: OWNED }, stage: { select: { name: true } } },
  });
}

// A line on a lead's record. The record holds where it has been: made,
// moved (and why, when it skipped or went back), put back. Edits to its
// details only stamp who last edited it (editedByName, editedAt).
async function record(tx: Prisma.TransactionClient, leadId: string, who: Who, e: { kind: string; summary: string; fromStage?: string | null; toStage?: string | null; reason?: string | null }) {
  await tx.leadEvent.create({
    data: { leadId, kind: e.kind, summary: e.summary, fromStage: e.fromStage ?? null, toStage: e.toStage ?? null, reason: e.reason ?? null, byId: who.id, byName: who.name },
  });
}
const edited = (who: Who) => ({ editedByName: who.name, editedAt: new Date() });

async function trash(
  tx: Prisma.TransactionClient,
  who: Who,
  // id: given when the delete is a step to undo, so its bin line goes with it
  t: { id?: string; teamId: string; spaceId: string | null; kind: string; title: string; data: unknown; reason: string },
) {
  await tx.spaceTrash.create({
    data: { id: t.id, teamId: t.teamId, spaceId: t.spaceId, kind: t.kind, title: t.title, data: t.data as Prisma.InputJsonValue, reason: t.reason, byId: who.id, byName: who.name },
  });
}

// ================= Sections, portals and boards =================

// Copies a page's structure (its portals, boards, stages, properties and
// tags; never its leads) under a new parent: how a portal becomes a template.
async function copyStructure(tx: Prisma.TransactionClient, fromId: string, into: { teamId: string; parentId: string | null; name: string; slug: string; sortOrder: number }, byId: string): Promise<string> {
  const from = await tx.space.findUniqueOrThrow({
    where: { id: fromId },
    select: {
      kind: true,
      stages: { select: { name: true, color: true, sortOrder: true, role: true, messages: { select: { name: true, channel: true, subject: true, body: true, note: true, sortOrder: true } } } },
      fields: { select: { name: true, kind: true, onCard: true, pins: true, required: true, sortOrder: true, options: { select: { name: true, color: true, sortOrder: true } } } },
      children: { select: { id: true, name: true, slug: true, sortOrder: true } },
    },
  });
  const made = await tx.space.create({ data: { teamId: into.teamId, parentId: into.parentId, kind: from.kind, name: into.name, slug: into.slug, sortOrder: into.sortOrder, createdById: byId } });
  for (const { messages, ...st } of from.stages) {
    const stage = await tx.boardStage.create({ data: { ...st, boardId: made.id }, select: { id: true } });
    if (messages.length) await tx.stageMessage.createMany({ data: messages.map((m) => ({ ...m, stageId: stage.id })) });
  }
  for (const f of from.fields) {
    const field = await tx.boardField.create({ data: { boardId: made.id, name: f.name, kind: f.kind, onCard: f.onCard, pins: f.pins, required: f.required, sortOrder: f.sortOrder } });
    if (f.options.length) await tx.fieldOption.createMany({ data: f.options.map((o) => ({ ...o, fieldId: field.id })) });
  }
  for (const child of from.children) await copyStructure(tx, child.id, { teamId: into.teamId, parentId: made.id, name: child.name, slug: child.slug, sortOrder: child.sortOrder }, byId);
  return made.id;
}

// A new section (on the department), portal (in a section) or board (in a
// portal); blank, or a copy of another one's structure. Under Leads, a new
// tab is always a blank spreadsheet. A blank board starts
// with three stages so it's usable at once. In Sales, a new portal or Leads
// tab is a new market, and its other page is made with it (lib/leadMarkets).
export async function createSpace(input: { teamId: string; parentId: string | null; name: string; copyFromId?: string | null }): Promise<Done & { id?: string; slug?: string; kind?: SpaceKind }> {
  const who = await whoFor(input.teamId);
  if ("error" in who) return who;
  // whoever builds, and Sales' Level 2 (lib/scope addsPages)
  const viewer = await getViewer();
  if (!viewer || !addsPages(viewer, input.teamId)) return { error: BUILDERS_ONLY };
  const name = cleanName(input.name);
  if (typeof name !== "string") return name;
  try {
    let kind: SpaceKind = CHILD_OF.department;
    // a new tab under Sales > Leads: a spreadsheet, not an outreach board
    let sheet = false;
    if (input.parentId) {
      const parent = await prisma.space.findUnique({ where: { id: input.parentId }, select: { teamId: true, kind: true, leadBank: true } });
      if (!parent || parent.teamId !== input.teamId) return { error: "That page no longer exists." };
      if (parent.kind === "board") return { error: "A board can't hold pages." };
      kind = CHILD_OF[parent.kind as "section" | "portal"];
      sheet = parent.leadBank;
    }
    const siblings = await prisma.space.findMany({ where: { teamId: input.teamId, parentId: input.parentId }, select: { slug: true, name: true, sortOrder: true } });
    if (siblings.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { error: `"${name}" already exists here.` };
    const market = (sheet || kind === "portal") && (await isSales(input.teamId)) ? await marketFor(input.teamId, sheet ? "tab" : "portal", name) : null;
    const slug = market?.slug ?? uniqueSlug(name, siblings.map((s) => s.slug));
    const sortOrder = Math.max(0, ...siblings.map((s) => s.sortOrder)) + 1;

    let id: string;
    let otherId: string | null = null;
    const withOther = async (tx: Prisma.TransactionClient, made: string) => {
      if (market?.other) otherId = await makeOther(tx, market.other, { teamId: input.teamId, name, slug, createdById: who.id });
      return made;
    };
    // undone, it goes with everything made in it (a copy's whole structure), and its other page
    const added = (made: string) => [made, ...(otherId ? [otherId] : [])].map((x) => ({ table: "Space", id: x }));
    const step = { depth: 9, label: `Added ${sheet ? "tab" : kind} "${name}"` };
    if (input.copyFromId && !sheet) {
      const source = await spaceOf(input.copyFromId);
      if (!source || source.teamId !== input.teamId) return { error: "The page to copy no longer exists." };
      if (source.kind !== kind) return { error: `Only another ${kind} can be copied here.` };
      id = await withUndo(added, () => prisma.$transaction(async (tx) => withOther(tx, await copyStructure(tx, source.id, { teamId: input.teamId, parentId: input.parentId, name, slug, sortOrder }, who.id)), { timeout: 30_000 }), step);
    } else {
      id = await withUndo(added, () => prisma.$transaction(async (tx) => {
        const made = await tx.space.create({ data: { teamId: input.teamId, parentId: input.parentId, kind, name, slug, sortOrder, createdById: who.id } });
        if (sheet) await makeSheet(tx, made.id);
        else if (kind === "board")
          await tx.boardStage.createMany({
            data: [
              { boardId: made.id, name: "To do", color: "gray", sortOrder: 1 },
              { boardId: made.id, name: "In progress", color: "blue", sortOrder: 2 },
              { boardId: made.id, name: "Done", color: "green", sortOrder: 3 },
            ],
          });
        return withOther(tx, made.id);
      }), step);
    }
    refreshTree();
    return { id, slug, kind };
  } catch (err) {
    return failed(err, "That couldn't be created. Try again.");
  }
}

// A department's new name, by anyone in it (Level 1: any). Only the name
// changes: its address (slug), people and work stay.
// a department's own name shows in everyone's sidebar: Level 1 and its
// Leads rename it, not its Members
export async function renameTeam(id: string, name: string): Promise<Done> {
  const who = await whoFor(id, true);
  if ("error" in who) return who;
  const n = cleanName(name);
  if (typeof n !== "string") return n;
  try {
    const [clash, was] = await Promise.all([
      prisma.team.findFirst({ where: { id: { not: id }, name: { equals: n, mode: "insensitive" } }, select: { name: true } }),
      prisma.team.findUnique({ where: { id }, select: { name: true } }),
    ]);
    if (clash) return { error: `"${clash.name}" already exists.` };
    await withUndo([{ table: "Team", id }], () => prisma.team.update({ where: { id }, data: { name: n } }), { depth: 0, label: `Renamed "${was?.name}" to "${n}"` });
    // the sidebar names every department
    revalidatePath("/", "layout");
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

// The departments in the order they're dragged into on Organization, the
// order the sidebar lists them in too (Abhishek, 23 Oct 2026). Whoever sets
// the app up (lib/scope setsUp). Only the ones shown move; any not shown
// (a Lead sees their own) keep their places.
export async function reorderDepartments(ids: string[]): Promise<Done> {
  const viewer = await getViewer();
  if (!viewer || !setsUp(viewer)) return { error: "Only Level 1 and Admin & Technical's Level 2 can reorder departments." };
  try {
    const all = await prisma.team.findMany({ select: { id: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
    if (new Set(ids).size !== ids.length || !ids.every((id) => all.some((t) => t.id === id))) {
      return { error: "The departments changed meanwhile. Refresh the page and try again." };
    }
    const queue = [...ids];
    const order = all.map((t) => (ids.includes(t.id) ? queue.shift()! : t.id));
    await prisma.$transaction(order.map((id, i) => prisma.team.update({ where: { id }, data: { sortOrder: i }, select: { id: true } })));
    // the sidebar lists every department
    revalidatePath("/", "layout");
    return {};
  } catch (err) {
    return failed(err, "That order couldn't be saved.");
  }
}

export async function renameSpace(id: string, name: string): Promise<Done> {
  const space = await spaceOf(id);
  if (!space) return { error: "That page no longer exists." };
  const who = await whoFor(space.teamId, true);
  if ("error" in who) return who;
  const n = cleanName(name);
  if (typeof n !== "string") return n;
  try {
    const clash = await prisma.space.findFirst({ where: { teamId: space.teamId, parentId: space.parentId, id: { not: id }, name: { equals: n, mode: "insensitive" } }, select: { id: true } });
    if (clash) return { error: `"${n}" already exists here.` };
    // a market's two pages go by one name (lib/leadMarkets); an outreach
    // board and its Leadwell leads' tag by another
    const pair = await pairOf(space);
    if (pair && (await prisma.space.count({ where: { teamId: space.teamId, parentId: pair.parentId, id: { not: pair.id }, name: { equals: n, mode: "insensitive" } } })))
      return { error: `"${n}" already exists in ${pair.kind === "portal" ? "Outreach" : "Leadwell"}.` };
    const portal = space.kind === "board" && !pair && space.parentId ? await spaceOf(space.parentId) : null;
    const tab = portal ? await tabOf(portal.teamId, portal.slug) : null;
    const tags = tab ? await prisma.fieldOption.findMany({ where: { field: { boardId: tab.id, kind: "multi", name: { equals: TAGS, mode: "insensitive" } } }, select: { id: true, name: true } }) : [];
    const tag = tags.some((t) => sameName(t.name, n) && !sameName(space.name, n)) ? undefined : tags.find((t) => sameName(t.name, space.name));
    const ids = [id, ...(pair ? [pair.id] : [])];
    await withUndo(
      [...ids.map((x) => ({ table: "Space", id: x })), ...(tag ? [{ table: "FieldOption", id: tag.id }] : [])],
      () => prisma.$transaction([prisma.space.updateMany({ where: { id: { in: ids } }, data: { name: n } }), ...(tag ? [prisma.fieldOption.update({ where: { id: tag.id }, data: { name: n } })] : [])]),
      { depth: 0, label: `Renamed "${space.name}" to "${n}"` },
    );
    refreshTree();
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

// Only an empty page goes: a section without portals, a portal without
// boards, a board without leads (its stages and properties go with it). A
// Leads tab also keeps the leads sent on from it, which its rows still show.
// A market's other page goes with it when that's empty too (lib/leadMarkets).
export async function deleteSpace(id: string, reason: string): Promise<Done> {
  const space = await spaceOf(id);
  if (!space) return { error: "That page no longer exists." };
  const who = await whoFor(space.teamId, true);
  if ("error" in who) return who;
  const r = cleanReason(reason);
  if (typeof r !== "string") return r;
  try {
    const [children, leads] = await Promise.all([prisma.space.count({ where: { parentId: id } }), prisma.lead.count({ where: { boardId: id } })]);
    if (children) return { error: `Move or delete what's inside "${space.name}" first.` };
    if (leads) return { error: `"${space.name}" still has ${leads} ${leads === 1 ? "lead" : "leads"}. Move or delete them first.` };
    // leads in its bin would have nowhere to come back to
    if (space.kind === "board" && (await prisma.spaceTrash.count({ where: { spaceId: id, kind: "lead", restoredAt: null } })))
      return { error: `"${space.name}" has deleted leads in its bin. Put them back and move them, or keep the board.` };
    const pair = await pairOf(space);
    const holds = pair
      ? await Promise.all([prisma.space.count({ where: { parentId: pair.id } }), prisma.lead.count({ where: { boardId: pair.id } }), prisma.spaceTrash.count({ where: { spaceId: pair.id, kind: "lead", restoredAt: null } })])
      : [];
    const going = [id, ...(pair && !holds.some(Boolean) ? [pair.id] : [])];
    const full = await prisma.space.findMany({
      where: { id: { in: going } },
      select: { id: true, kind: true, name: true, slug: true, parentId: true, sortOrder: true, stages: { select: { name: true, color: true, sortOrder: true } }, fields: { select: { name: true, kind: true, onCard: true, required: true, options: { select: { name: true, color: true } } } } },
    });
    const bins = full.map((page) => ({ page, bin: randomUUID() }));
    await withUndo(
      bins.flatMap(({ page, bin }) => [{ table: "Space", id: page.id }, { table: "SpaceTrash", id: bin }]),
      () =>
        prisma.$transaction(async (tx) => {
          for (const { page, bin } of bins) {
            await trash(tx, who, { id: bin, teamId: space.teamId, spaceId: page.parentId, kind: page.kind, title: page.name, data: page, reason: r });
            await tx.space.delete({ where: { id: page.id } });
          }
        }),
      { depth: 9, label: `Deleted ${space.kind} "${space.name}"` },
    );
    refreshTree();
    return {};
  } catch (err) {
    return failed(err, "That couldn't be deleted.");
  }
}

// ================= Stages =================

export async function createStage(boardId: string, name: string, color?: string, afterId?: string | null): Promise<Done & { stage?: StageData }> {
  const board = await spaceOf(boardId);
  if (!board || board.kind !== "board") return { error: "That board no longer exists." };
  const who = await whoFor(board.teamId);
  if ("error" in who) return who;
  const viewer = await getViewer();
  if (!viewer || !addsStages(viewer, board.teamId)) return { error: BUILDERS_ONLY };
  const n = cleanName(name);
  if (typeof n !== "string") return n;
  try {
    const stages = await prisma.boardStage.findMany({ where: { boardId }, select: { id: true, sortOrder: true }, orderBy: { sortOrder: "asc" } });
    let sortOrder = (stages.at(-1)?.sortOrder ?? 0) + 1;
    const at = afterId ? stages.findIndex((s) => s.id === afterId) : -1;
    if (at >= 0) sortOrder = at === stages.length - 1 ? stages[at].sortOrder + 1 : (stages[at].sortOrder + stages[at + 1].sortOrder) / 2;
    const c = color && isColor(color) ? color : COLOR_NAMES[stages.length % COLOR_NAMES.length];
    const stage = await withUndo((made) => [{ table: "BoardStage", id: made.id }], () => prisma.boardStage.create({ data: { boardId, name: n, color: c, sortOrder }, select: { id: true, name: true, color: true } }));
    return { stage };
  } catch (err) {
    return failed(err, "That stage couldn't be added.");
  }
}

export async function renameStage(id: string, name: string): Promise<Done> {
  const stage = await boardOfStage(id);
  if (!stage) return { error: "That stage no longer exists." };
  const who = await whoFor(stage.board.teamId, true);
  if ("error" in who) return who;
  const n = cleanName(name);
  if (typeof n !== "string") return n;
  try {
    // what it's for stays with it under its new name (lib/space roleOf)
    const to = keepDay(stage.name, n);
    await withUndo([{ table: "BoardStage", id }], () => prisma.boardStage.update({ where: { id }, data: { name: to, role: roleOf(stage) } }), { depth: 0, label: `Renamed "${stage.name}" to "${to}"` });
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

// whoever adds stages puts them in order too (lib/scope addsStages): Sales as well
export async function orderStages(boardId: string, ids: string[]): Promise<Done> {
  const board = await spaceOf(boardId);
  if (!board || board.kind !== "board") return { error: "That board no longer exists." };
  const who = await whoFor(board.teamId);
  if ("error" in who) return who;
  const viewer = await getViewer();
  if (!viewer || !addsStages(viewer, board.teamId)) return { error: BUILDERS_ONLY };
  try {
    const stages = await prisma.boardStage.findMany({ where: { boardId }, select: { id: true } });
    if (ids.length !== stages.length || new Set(ids).size !== ids.length || !stages.every((st) => ids.includes(st.id)))
      return { error: "The stages changed meanwhile. Refresh and try again." };
    await prisma.$transaction(ids.map((id, i) => prisma.boardStage.update({ where: { id }, data: { sortOrder: i + 1 } })));
    return {};
  } catch (err) {
    return failed(err, "That order couldn't be saved.");
  }
}

// An empty stage only, and never a board's last one
export async function deleteStage(id: string, reason: string): Promise<Done> {
  const stage = await boardOfStage(id);
  if (!stage) return { error: "That stage no longer exists." };
  const who = await whoFor(stage.board.teamId, true);
  if ("error" in who) return who;
  const r = cleanReason(reason);
  if (typeof r !== "string") return r;
  try {
    const [leads, stages] = await Promise.all([prisma.lead.count({ where: { stageId: id } }), prisma.boardStage.count({ where: { boardId: stage.boardId } })]);
    if (leads) return { error: `"${stage.name}" still has ${leads} ${leads === 1 ? "lead" : "leads"}. Move them to another stage first.` };
    if (stages <= 1) return { error: "A board needs at least one stage." };
    const bin = randomUUID();
    await withUndo(
      [{ table: "BoardStage", id }, { table: "SpaceTrash", id: bin }],
      () =>
        prisma.$transaction(async (tx) => {
          await trash(tx, who, { id: bin, teamId: stage.board.teamId, spaceId: stage.boardId, kind: "stage", title: stage.name, data: { name: stage.name, color: stage.color, sortOrder: stage.sortOrder }, reason: r });
          await tx.boardStage.delete({ where: { id } });
        }),
      { label: `Deleted stage "${stage.name}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That stage couldn't be deleted.");
  }
}

// ================= Properties and their tags =================

export async function renameField(id: string, name: string): Promise<Done> {
  const field = await boardOfField(id);
  if (!field) return { error: "That property no longer exists." };
  const who = await whoFor(field.board.teamId, true);
  if ("error" in who) return who;
  const n = cleanName(name);
  if (typeof n !== "string") return n;
  try {
    const clash = await prisma.boardField.findFirst({ where: { boardId: field.boardId, id: { not: id }, name: { equals: n, mode: "insensitive" } }, select: { id: true } });
    if (clash) return { error: `"${n}" already exists on this board.` };
    await withUndo([{ table: "BoardField", id }], () => prisma.boardField.update({ where: { id }, data: { name: n } }), { depth: 0, label: `Renamed "${field.name}" to "${n}"` });
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

// pins: a links property's pages pinned to the cards (lib/space PAGE_PINS)
export async function setFieldFlags(id: string, flags: { onCard?: boolean; required?: boolean; pins?: string[] }): Promise<Done> {
  const field = await boardOfField(id);
  if (!field) return { error: "That property no longer exists." };
  const who = await whoFor(field.board.teamId, true);
  if ("error" in who) return who;
  const data: { onCard?: boolean; required?: boolean; pins?: string[] } = {};
  if (typeof flags.onCard === "boolean") data.onCard = flags.onCard;
  if (typeof flags.required === "boolean") data.required = flags.required;
  if (Array.isArray(flags.pins)) data.pins = [...new Set(flags.pins.filter((p) => PAGE_PINS.includes(p)))];
  try {
    await withUndo([{ table: "BoardField", id }], () => prisma.boardField.update({ where: { id }, data }), { depth: 0, label: `Edited property "${field.name}"` });
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// A new tag on a property, typed by anyone working the board. Typing one
// that exists (in any case) just returns it.
export async function addOption(fieldId: string, name: string): Promise<Done & { option?: OptionData }> {
  const field = await boardOfField(fieldId);
  if (!field) return { error: "That property no longer exists." };
  const who = await whoFor(field.board.teamId);
  if ("error" in who) return who;
  if (field.kind !== "select" && field.kind !== "multi") return { error: "Only tag properties take tags." };
  const n = cleanName(name, "a tag");
  if (typeof n !== "string") return n;
  try {
    const same = field.options.find((o) => o.name.toLowerCase() === n.toLowerCase());
    if (same) return { option: { id: same.id, name: same.name, color: same.color } };
    const sortOrder = Math.max(0, ...field.options.map((o) => o.sortOrder)) + 1;
    const color = COLOR_NAMES[(field.options.length % (COLOR_NAMES.length - 1)) + 1];
    const option = await withUndo((made) => [{ table: "FieldOption", id: made.id }], () => prisma.fieldOption.create({ data: { fieldId, name: n, color, sortOrder }, select: { id: true, name: true, color: true } }), { label: `Added tag "${n}"` });
    return { option };
  } catch (err) {
    return failed(err, "That tag couldn't be added.");
  }
}

async function optionWithBoard(id: string) {
  return prisma.fieldOption.findUnique({ where: { id }, select: { id: true, name: true, color: true, fieldId: true, field: { select: { name: true, boardId: true, board: { select: { teamId: true } } } } } });
}

export async function renameOption(id: string, name: string): Promise<Done> {
  const option = await optionWithBoard(id);
  if (!option) return { error: "That tag no longer exists." };
  const who = await whoFor(option.field.board.teamId, true);
  if ("error" in who) return who;
  const n = cleanName(name, "a tag");
  if (typeof n !== "string") return n;
  try {
    const clash = await prisma.fieldOption.findFirst({ where: { fieldId: option.fieldId, id: { not: id }, name: { equals: n, mode: "insensitive" } }, select: { id: true } });
    if (clash) return { error: `"${n}" already exists.` };
    await withUndo([{ table: "FieldOption", id }], () => prisma.fieldOption.update({ where: { id }, data: { name: n } }), { depth: 0, label: `Renamed "${option.name}" to "${n}"` });
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

export async function deleteOption(id: string, reason: string): Promise<Done> {
  const option = await optionWithBoard(id);
  if (!option) return { error: "That tag no longer exists." };
  const who = await whoFor(option.field.board.teamId, true);
  if ("error" in who) return who;
  const r = cleanReason(reason);
  if (typeof r !== "string") return r;
  try {
    const fid = option.fieldId;
    // the leads it's on, so Undo puts it back on them too
    const on = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Lead" WHERE "boardId" = ${option.field.boardId} AND jsonb_typeof("values"->${fid}::text) = 'array' AND ("values"->${fid}::text) ? ${id}::text`;
    const bin = randomUUID();
    await withUndo([{ table: "FieldOption", id }, { table: "SpaceTrash", id: bin }, ...on.map((l) => ({ table: "Lead", id: l.id }))], () => prisma.$transaction(async (tx) => {
      // taken off in one statement, so a tag picked meanwhile isn't lost
      const had = await tx.$queryRaw<{ id: string }[]>`
        UPDATE "Lead" SET "values" = CASE
          WHEN jsonb_array_length(("values"->${fid}::text) - ${id}::text) = 0 THEN "values" - ${fid}::text
          ELSE jsonb_set("values", ARRAY[${fid}::text], ("values"->${fid}::text) - ${id}::text, true) END
        WHERE "boardId" = ${option.field.boardId} AND jsonb_typeof("values"->${fid}::text) = 'array' AND ("values"->${fid}::text) ? ${id}::text
        RETURNING id`;
      await trash(tx, who, { id: bin, teamId: option.field.board.teamId, spaceId: option.field.boardId, kind: "option", title: `${option.field.name}: ${option.name}`, data: { option, leads: had.map((l) => l.id) }, reason: r });
      await tx.fieldOption.delete({ where: { id } });
    }), { depth: 0, label: `Deleted tag "${option.name}"` });
    return {};
  } catch (err) {
    return failed(err, "That tag couldn't be deleted.");
  }
}

// ================= Leads =================

// Every lead starts at the board's first stage, wherever it was added from
// (with the podcast's links, when given, on the board's links property, and
// a Leads tab's people and notes: Abhishek, 3 Nov 2026), given to whoever
// added it until someone hands it on
export async function createLead(boardId: string, title: string, links: { label: string; url: string }[] = [], more: { contacts?: Contact[]; notes?: string; tags?: string[]; offer?: string } = {}): Promise<Done & { id?: string; same?: SameLead[] }> {
  const board = await spaceOf(boardId);
  if (!board || board.kind !== "board") return { error: "That board no longer exists." };
  const who = await whoFor(board.teamId);
  if ("error" in who) return who;
  const n = (title ?? "").trim().replace(/\s+/g, " ");
  if (!n) return { error: "Give the lead a name." };
  if (n.length > 200) return { error: "That name is too long." };
  // a Sales lead (lib/leadDupes): someone to reach, and a YouTube channel or Instagram page no other lead has
  const sales = await isSales(board.teamId);
  const channels = sales ? channelsIn(Array.isArray(links) ? links : [], more.contacts ?? []) : [];
  const already = (same: SameLead[]) => ({ error: `This lead is already in Easeus HQ: ${sameLine(same[0])}.`, same });
  if (sales) {
    if (!reachable(more.contacts)) return { error: NEEDS_CONTACT };
    const same = await sameChannel(channels, who);
    if (same.length) return already(same);
  }
  try {
    const stage = await prisma.boardStage.findFirst({ where: { boardId }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
    if (!stage) return { error: "This board has no stages yet." };
    const stageId = stage.id;
    const id = await withUndo((made: string) => [{ table: "Lead", id: made }], () => prisma.$transaction(async (tx) => {
      if (channels.length) {
        await takeTurns(tx);
        const same = await sameChannel(channels, who);
        if (same.length) throw new AlreadyThere(same);
      }
      const values: Record<string, unknown> = {};
      for (const [kind, v] of [["links", links], ["contacts", more.contacts ?? []]] as const) {
        if (!v.length) continue;
        const field = await tx.boardField.findFirst({ where: { boardId, kind }, orderBy: { sortOrder: "asc" }, select: { id: true } });
        const clean = field ? cleanValue(kind, v) : null;
        if (!field || !clean || !("value" in clean) || !clean.value) continue;
        // a contact's email is stamped with when it was put on the lead (lib/space stampEmails)
        values[field.id] = kind === "contacts" ? stampEmails(clean.value as Contact[], {}, new Date().toISOString()) : clean.value;
      }
      // Leadwell's tags (lib/leadSheet TAGS): only the property's own
      if (more.tags?.length) {
        const field = await tx.boardField.findFirst({ where: { boardId, kind: "multi", name: { equals: "Tags", mode: "insensitive" } }, select: { id: true, options: { select: { id: true } } } });
        const clean = field ? cleanValue("multi", more.tags, field.options.map((o) => o.id)) : null;
        if (field && clean && "value" in clean && clean.value) values[field.id] = clean.value;
      }
      // the outreach board it's for (lib/leadMarkets), one of its market's
      if (more.offer) {
        const offer = await offerTags(tx, boardId, (await portalOf(board.teamId, board.slug))?.children ?? [], String(more.offer), values);
        if (offer) values[offer.fieldId] = offer.tags;
      }
      const notes = String(more.notes ?? "").slice(0, 100_000);
      const tagged = await withTabTag(tx, board, values);
      const lead = await tx.lead.create({ data: { boardId, stageId, title: n, values: tagged as Prisma.InputJsonValue, notes, sortOrder: Date.now(), createdById: who.id, assignedToId: who.id, assignedByName: who.name, assignedAt: new Date() }, select: { id: true } });
      await record(tx, lead.id, who, { kind: "created", summary: `Created in ${stage.name}`, toStage: stage.name });
      return lead.id;
    }));
    return { id };
  } catch (err) {
    if (err instanceof AlreadyThere) return already(err.same);
    return failed(err, "That lead couldn't be added.");
  }
}

// The leads already holding a new lead's YouTube channel or Instagram page, checked while its
// links are typed (lib/leadDupes)
export async function leadsWithChannel(boardId: string, links: { url: string }[], contacts: Contact[], viewerId?: string): Promise<{ same: SameLead[] }> {
  const board = await spaceOf(boardId);
  if (!board) return { same: [] };
  const who = await whoFor(board.teamId);
  if ("error" in who) return { same: [] };
  const channels = channelsIn(Array.isArray(links) ? links.slice(0, 50) : [], Array.isArray(contacts) ? contacts.slice(0, 50) : []);
  return { same: await sameChannel(channels, await askerOf(who, viewerId)) };
}

// Leadwell's search: who already has what they typed (lib/leadDupes
// registered). Level 1 needs none of it: every lead is on their list.
export async function findRegistered(boardId: string, query: string, viewerId?: string): Promise<Done & { found?: SameLead[] }> {
  const board = await spaceOf(boardId);
  if (!board) return { error: "That board no longer exists. Refresh and try again." };
  const who = await whoFor(board.teamId);
  if ("error" in who) return who;
  try {
    const asker = await askerOf(who, viewerId);
    if (isFounder(asker) || !(await isSales(board.teamId))) return { found: [] };
    return { found: await registered(String(query ?? ""), asker) };
  } catch (err) {
    return failed(err, "That couldn't be checked. Try again.");
  }
}

export async function renameLead(id: string, title: string): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const n = (title ?? "").trim().replace(/\s+/g, " ");
  if (!n) return { error: "Give the lead a name." };
  if (n.length > 200) return { error: "That name is too long." };
  if (n === lead.title) return {};
  try {
    await withUndo([{ table: "Lead", id }], () => prisma.lead.update({ where: { id }, data: { title: n, ...edited(who) } }), { depth: 0, label: `Renamed "${lead.title}" to "${n}"` });
    return {};
  } catch (err) {
    return failed(err, "That name couldn't be saved.");
  }
}

// One property's value: checked for its kind, written alone (so two people
// editing different properties never overwrite each other), and noted.
export async function setLeadValue(id: string, fieldId: string, value: unknown): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  try {
    const field = await boardOfField(fieldId);
    if (!field || field.boardId !== lead.boardId || !isFieldKind(field.kind)) return { error: "That property no longer exists. Refresh and try again." };
    const clean = cleanValue(field.kind, value, field.options.map((o) => o.id));
    if ("error" in clean) return clean;
    // a contact's email is stamped with when its address was put on the lead (lib/space stampEmails)
    const v = field.kind === "contacts" && Array.isArray(clean.value) ? stampEmails(clean.value as Contact[], lead.values, new Date().toISOString()) : clean.value;
    // a YouTube channel or Instagram page newly put on a Sales lead mustn't be another lead's (lib/leadDupes)
    if ((field.kind === "links" || field.kind === "contacts") && (await isSales(lead.board.teamId))) {
      const had = new Set(channelsOfValues(lead.values));
      const fresh = channelsOfValues({ ...(lead.values as Record<string, unknown>), [fieldId]: v }).filter((k) => !had.has(k));
      const same = fresh.length ? await sameChannel(fresh, who, id) : [];
      if (same.length) return { error: `That ${fresh.length === 1 ? linkKind(fresh[0]) : "YouTube channel or Instagram page"} is already on another lead: ${sameLine(same[0])}.` };
    }
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        v == null
          ? prisma.$executeRaw`UPDATE "Lead" SET "values" = "values" - ${fieldId}::text, "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "values" = jsonb_set(coalesce("values", '{}'::jsonb), ARRAY[${fieldId}::text], ${JSON.stringify(v)}::jsonb, true), "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`,
      { depth: 0, label: `Changed ${field.name} on "${lead.title}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// Instagram and LinkedIn, tapped: Accepted (LinkedIn's request taken) and
// Replied, per contact, with the day marked on. Each mark is written alone,
// so two people marking the same lead keep both. On LinkedIn a reply needs
// the request accepted first (Abhishek, 17 Oct 2026); clearing Accepted
// clears the reply with it. Replied moves a lead on a day to Replied;
// untapped, it goes back (lib/leadMoves.ts).
export async function setLeadMark(id: string, change: MarkChange): Promise<Done> {
  const { contact, platform, kind, day } = change ?? ({} as MarkChange);
  if (!MARKED.includes(platform) || !MARK_KINDS.includes(kind)) return { error: "That couldn't be read." };
  if (typeof contact !== "string" || !contact || contact.length > 64) return { error: "That person couldn't be found." };
  if (day !== null && (typeof day !== "string" || !day || day.length > 80)) return { error: "That day couldn't be found." };
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const name = contactName(lead.values, contact);
  const why = `${name ? `${name} replied` : "Replied"} on ${PLATFORM_NAME[platform]}`;
  try {
    const row = await prisma.lead.findUnique({ where: { id }, select: { marks: true } });
    const raw = (row?.marks ?? {}) as Record<string, unknown>;
    // marks kept by platform alone (before 17 Oct 2026) move under the first contact once
    if (MARKED.some((p) => p in raw)) {
      const first = Object.values(lead.values as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v : [])).find((c) => c && typeof c === "object" && "channels" in c) as { id?: string } | undefined;
      await prisma.$executeRaw`UPDATE "Lead" SET "marks" = ${JSON.stringify(readMarks(raw, first?.id ?? NO_CONTACT))}::jsonb WHERE id = ${id}`;
    }
    const marks = readMarks(raw, contact);
    if (day !== null && platform === "linkedin" && kind === "replied" && !marks[contact]?.linkedin?.accepted) return { error: "Mark the connection request accepted first." };
    // the mark, and the move to Replied (or back) it makes: one step
    await withUndo([{ table: "Lead", id }], async () => {
      if (day === null) {
        await prisma.$executeRaw`UPDATE "Lead" SET "marks" = "marks" #- ARRAY[${contact}::text, ${platform}::text, ${kind}::text], "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`;
        if (kind === "accepted") await prisma.$executeRaw`UPDATE "Lead" SET "marks" = "marks" #- ARRAY[${contact}::text, ${platform}::text, 'replied'] WHERE id = ${id}`;
      } else {
        const mark = JSON.stringify({ day, at: new Date().toISOString() });
        await prisma.$executeRaw`UPDATE "Lead" SET "marks" = coalesce("marks", '{}'::jsonb) || jsonb_build_object(${contact}::text, coalesce("marks" -> ${contact}::text, '{}'::jsonb) || jsonb_build_object(${platform}::text, coalesce("marks" -> ${contact}::text -> ${platform}::text, '{}'::jsonb) || jsonb_build_object(${kind}::text, ${mark}::jsonb))), "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`;
      }
      const undoesReply = day === null && (kind === "replied" || (kind === "accepted" && !!marks[contact]?.[platform]?.replied));
      if (kind === "replied" && day !== null) await moveToReplied(id, who, why);
      else if (undoesReply) await undoReplied(id, who, why);
    }, { label: `${day === null ? "Unmarked" : "Marked"} "${lead.title}" ${kind} on ${PLATFORM_NAME[platform]}` });
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// A contact's name on a lead, by its id, from whichever field holds the people
function contactName(values: unknown, id: string): string | null {
  for (const v of Object.values((values ?? {}) as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    const c = v.find((x) => x && typeof x === "object" && (x as { id?: string }).id === id) as { name?: string } | undefined;
    if (c) return c.name?.trim() || null;
  }
  return null;
}

// The message picked for a day (or stage) with more than one, kept per
// lead; null forgets it. Written alone, so picks on other days stay.
export async function pickMessage(id: string, key: string, messageId: string | null): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (typeof key !== "string" || !key || key.length > 80) return { error: "That day couldn't be found." };
  try {
    if (messageId == null) await withUndo([{ table: "Lead", id }], () => prisma.$executeRaw`UPDATE "Lead" SET "picks" = "picks" - ${key}::text WHERE id = ${id}`, { depth: 0 });
    else {
      const ok = await prisma.stageMessage.count({ where: { id: messageId, stage: { boardId: lead.boardId } } });
      if (!ok) return { error: "That message no longer exists. Refresh and try again." };
      await withUndo([{ table: "Lead", id }], () => prisma.$executeRaw`UPDATE "Lead" SET "picks" = jsonb_set(coalesce("picks", '{}'::jsonb), ARRAY[${key}::text], ${JSON.stringify(messageId)}::jsonb, true) WHERE id = ${id}`, { depth: 0 });
    }
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// A platform turned on or off by hand for one person on a lead (lib/space
// sendsOn), kept in its picks; null goes back to whether they have the handle
export async function setSendOn(id: string, platform: string, person: string | null, value: "on" | "off" | null): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (!["email", "instagram", "linkedin"].includes(platform) || (person != null && (typeof person !== "string" || !person || person.length > 60))) return { error: "That couldn't be found." };
  const key = `send:${platform}${person ? `@${person}` : ""}`;
  try {
    if (value != null && value !== "on" && value !== "off") return { error: "That couldn't be saved." };
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        value == null
          ? prisma.$executeRaw`UPDATE "Lead" SET "picks" = "picks" - ${key}::text WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "picks" = jsonb_set(coalesce("picks", '{}'::jsonb), ARRAY[${key}::text], ${JSON.stringify(value)}::jsonb, true) WHERE id = ${id}`,
      { depth: 0 },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// The address a person's emails go out from, set by hand (Abhishek, 10 Nov
// 2026): for when the mail tracker didn't see it, or another one was used.
// null goes back to the tracker's. person: a contact's id, or "_" for the lead.
export async function setSentFrom(id: string, person: string, email: string | null): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const key = String(person ?? "").slice(0, 64);
  if (!key) return { error: "That person is no longer on the lead." };
  const address = (email ?? "").trim().toLowerCase();
  if (address && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return { error: "That isn't an email address." };
  try {
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        !address
          ? prisma.$executeRaw`UPDATE "Lead" SET "sentFrom" = "sentFrom" - ${key}::text WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "sentFrom" = jsonb_set(coalesce("sentFrom", '{}'::jsonb), ARRAY[${key}::text], to_jsonb(${address.slice(0, 254)}::text), true) WHERE id = ${id}`,
      { depth: 0 },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// A message approved as ready to send, for one person on the lead ("msgId@c2";
// an opener's own message for that opener, "msgId#1@c2"), or no longer (on:
// false, which takes off the one standing for it too: lib/space approvalKeys). Written
// alone, so approvals by others stay.
export async function approveMessage(id: string, key: string, on: boolean): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (typeof key !== "string" || !key || key.length > 120) return { error: "That message couldn't be found." };
  const messageId = key.split(/[@#]/)[0];
  if (!(await prisma.stageMessage.count({ where: { id: messageId, stage: { boardId: lead.boardId } } }))) return { error: "That message no longer exists. Refresh and try again." };
  try {
    const [own, standing] = approvalKeys(key);
    const mark = JSON.stringify({ by: who.name, at: new Date().toISOString() });
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        !on
          ? prisma.$executeRaw`UPDATE "Lead" SET "approvals" = "approvals" - ${own}::text - ${standing}::text WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "approvals" = jsonb_set(coalesce("approvals", '{}'::jsonb), ARRAY[${key}::text], ${mark}::jsonb, true) WHERE id = ${id}`,
      { depth: 0, label: `${on ? "Approved a message on" : "Removed an approval on"} "${lead.title}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// Approve all (Abhishek, 4 Dec 2026): every message the lead window shows,
// for everyone on the lead, in one save and one undo step; on false, all of
// them taken off again (keys then include the ones standing for them).
// keys: as the lead window works them out (lib/space approvalKey).
export async function approveMessages(id: string, keys: string[], on = true): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (!Array.isArray(keys) || !keys.length || keys.length > 1000 || keys.some((k) => typeof k !== "string" || !k || k.length > 120)) return { error: "Those messages couldn't be found." };
  const ids = [...new Set(keys.map((k) => k.split(/[@#]/)[0]))];
  if ((await prisma.stageMessage.count({ where: { id: { in: ids }, stage: { boardId: lead.boardId } } })) !== ids.length) return { error: "A message no longer exists. Refresh and try again." };
  try {
    const mark = { by: who.name, at: new Date().toISOString() };
    const add = JSON.stringify(Object.fromEntries(keys.map((k) => [k, mark])));
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        on
          ? prisma.$executeRaw`UPDATE "Lead" SET "approvals" = coalesce("approvals", '{}'::jsonb) || ${add}::jsonb WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "approvals" = coalesce("approvals", '{}'::jsonb) - ${keys}::text[] WHERE id = ${id}`,
      { depth: 0, label: `${on ? "Approved" : "Took the approval off"} every message on "${lead.title}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// Which of a lead's openers its messages use (lead.openers: main, backups)
export async function pickOpener(id: string, index: number): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (!Number.isInteger(index) || index < 0 || index > 20) return { error: "That opener couldn't be found." };
  try {
    await withUndo([{ table: "Lead", id }], () => prisma.$executeRaw`UPDATE "Lead" SET "picks" = jsonb_set(coalesce("picks", '{}'::jsonb), ARRAY['opener'], ${JSON.stringify(String(index))}::jsonb, true) WHERE id = ${id}`, { depth: 0 });
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

export async function setLeadNotes(id: string, notes: string): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const text = String(notes ?? "").slice(0, 100_000);
  try {
    await withUndo([{ table: "Lead", id }], () => prisma.lead.update({ where: { id }, data: { notes: text, ...edited(who) } }), { depth: 0 });
    return {};
  } catch (err) {
    return failed(err, "The write-up couldn't be saved.");
  }
}

// Who the lead is given to: anyone on staff who works in this department,
// or Level 1. Not a line in its history (that holds stage moves); it stamps
// who last edited it.
export async function assignLead(id: string, userId: string | null): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if ((userId ?? null) === lead.assignedToId) return {};
  // in Sales each lead is its person's own (lib/scope): Level 1 hands them out, or its person through their Claude, and one always has someone
  if (lead.board.team.slug === DEPT.sales) {
    if (!who.founder && !viaClaude()) return { error: "Only Level 1 can give this lead to someone else." };
    if (!userId) return { error: "This lead needs someone. Pick who it goes to." };
  }
  try {
    let name = "";
    if (userId) {
      const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, role: true, email: true, employment: true, departments: { select: { id: true } } } });
      if (!person || person.employment === "former") return { error: "That person isn't on the team any more." };
      if (!isFounder(person) && !person.departments.some((d) => d.id === lead.board.teamId)) return { error: `${person.name} isn't in this department.` };
      name = person.name;
    }
    const before = lead.assignedToId ? ((await prisma.user.findUnique({ where: { id: lead.assignedToId }, select: { name: true } }))?.name ?? "someone") : null;
    // who passed it to whom stays on its record, hand-off after hand-off
    const summary = userId ? (before ? `Reassigned from ${before} to ${name}` : `Assigned to ${name}`) : `Unassigned from ${before}`;
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        prisma.$transaction(async (tx) => {
          await tx.lead.update({ where: { id }, data: { assignedToId: userId, assignedByName: userId ? who.name : null, assignedAt: userId ? new Date() : null, ...edited(who) } });
          await record(tx, id, who, { kind: "assigned", summary });
        }),
      { label: userId ? `Assigned "${lead.title}" to ${name}` : `Unassigned "${lead.title}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// Into another stage. One step forward needs nothing; going back, or
// skipping ahead, needs a reason, which stays on the lead's record. Without
// one, the answer says so ({ needsReason }) and nothing moves. Into Ready to
// reach out or any stage after it (Abhishek, 9 Nov 2026), only once every
// message is approved and its fill-ins filled (lib/space needsApprovals,
// approvalsMissing), reason or not; into a Replied row step, only that
// step's own messages (28 Nov 2026).
// reply: who wrote back and where, asked as a lead moves into a Replied
// stage (Ashmit, 12 Dec 2026), kept on the lead (lib/space replyVars) and
// in the move's record, so whoever looks next sees it on the card
export async function moveLead(id: string, toStageId: string, sortOrder: number, reason?: string, reply?: ReplyInput): Promise<Done & { needsReason?: boolean }> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (!Number.isFinite(sortOrder)) return { error: "That move couldn't be saved." };
  try {
    if (toStageId === lead.stageId) {
      await prisma.lead.update({ where: { id }, data: { sortOrder } });
      return {};
    }
    const stages = await prisma.boardStage.findMany({ where: { boardId: lead.boardId }, select: { id: true, name: true, role: true }, orderBy: { sortOrder: "asc" } });
    const to = stages.find((s) => s.id === toStageId);
    if (!to) return { error: "That stage no longer exists. Refresh and try again." };
    // who replied and where, into the lead's fill-ins as it moves
    let replied: Record<string, string> | null = null;
    if (reply && isReplied(to)) {
      const current = await prisma.lead.findUnique({ where: { id }, select: { vars: true } });
      replied = replyVars((current?.vars ?? {}) as Record<string, unknown>, reply);
      if (!replied) return { error: "Say who replied, and where." };
    }
    const repliedLine = reply && replied ? `${reply.who.trim()} replied on ${PLATFORM_NAME[reply.on as Platform] ?? reply.on}` : null;
    if (needsApprovals(stages, toStageId, lead.stageId)) {
      const [full, messages, fields] = await Promise.all([
        prisma.lead.findUnique({ where: { id }, select: { picks: true, approvals: true, vars: true, drafts: true, openers: true, createdAt: true } }),
        prisma.stageMessage.findMany({ where: { stage: { boardId: lead.boardId } }, select: { id: true, stageId: true, name: true, channel: true, subject: true, body: true }, orderBy: [{ stage: { sortOrder: "asc" } }, { sortOrder: "asc" }] }),
        prisma.boardField.findMany({ where: { boardId: lead.boardId, kind: "contacts" }, select: { id: true, kind: true } }),
      ]);
      // opened as the lead window has it: each address's tracked emails since it was put on the lead (org/space/data.ts)
      const starts = [...emailStarts(lead.values, full?.createdAt ?? new Date(0))];
      const opened = starts.length > 0 && (await prisma.trackedMail.count({ where: { OR: starts.map(([to, at]) => ({ to, sentAt: { gte: new Date(at) } })), opens: { gt: 0 } } })) > 0;
      // still before Day 1: whether Email 1 will be opened isn't known, so both of Day 2's versions (lib/space chosenAll)
      const early = stages.findIndex((s) => s.id === lead.stageId) < stages.findIndex((s) => dayOf(s.name) != null);
      const values = (lead.values ?? {}) as Record<string, unknown>;
      const contactFields = fields as Pick<FieldData, "id" | "kind">[];
      const missing = approvalsMissing(
        { stages, messages },
        {
          picks: (full?.picks ?? {}) as Record<string, string>,
          approvals: (full?.approvals ?? {}) as Record<string, Approval>,
          // the values the Fill in form shows: typed, else known (Name, Podcast)
          vars: leadVars({ title: lead.title, values, vars: (full?.vars ?? {}) as Record<string, string> }, contactFields),
        },
        { drafts: (full?.drafts ?? {}) as Prepared["drafts"], openers: (Array.isArray(full?.openers) ? full.openers : []) as Opener[] },
        leadPeople(values, contactFields),
        early ? null : opened,
        fields.length > 0,
        toStageId,
      );
      if (missing.length) return { error: unapprovedText(missing) };
    }
    const needs = moveNeedsReason(stages, lead.stageId, toStageId);
    // a reply is its own reason for skipping ahead
    const why = ((reason ?? "").trim() || repliedLine || "").slice(0, 2000);
    if (needs && !why) return { needsReason: true, error: "Say why it's skipping ahead or going back." };
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        prisma.$transaction(async (tx) => {
          await tx.lead.update({ where: { id }, data: { stageId: toStageId, sortOrder, stageSince: new Date() } });
          if (replied) await tx.$executeRaw`UPDATE "Lead" SET "vars" = coalesce("vars", '{}'::jsonb) || ${JSON.stringify(replied)}::jsonb WHERE id = ${id}`;
          await record(tx, id, who, {
            kind: "moved",
            summary: `Moved from ${lead.stage.name} to ${to.name}${repliedLine ? `: ${repliedLine}` : ""}`,
            fromStage: lead.stage.name,
            toStage: to.name,
            reason: needs ? why : null,
          });
        }),
      { label: `Moved "${lead.title}" to ${to.name}` },
    );
    return {};
  } catch (err) {
    return failed(err, "That move couldn't be saved.");
  }
}

// Within its own stage: no record, nothing to say
export async function reorderLead(id: string, sortOrder: number): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (!Number.isFinite(sortOrder)) return { error: "That order couldn't be saved." };
  try {
    await prisma.lead.update({ where: { id }, data: { sortOrder } });
    return {};
  } catch (err) {
    return failed(err, "That order couldn't be saved.");
  }
}

// Into the bin, with its whole record and the reason
export async function deleteLead(id: string, reason: string): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const r = cleanReason(reason);
  if (typeof r !== "string") return r;
  try {
    const full = await prisma.lead.findUniqueOrThrow({ where: { id }, include: { events: true } });
    const bin = randomUUID();
    await withUndo(
      [{ table: "Lead", id }, { table: "SpaceTrash", id: bin }],
      () =>
        prisma.$transaction(async (tx) => {
          await trash(tx, who, { id: bin, teamId: lead.board.teamId, spaceId: lead.boardId, kind: "lead", title: lead.title, data: { ...full, stageName: lead.stage.name }, reason: r });
          await tx.lead.delete({ where: { id } });
        }),
      { label: `Deleted lead "${lead.title}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That lead couldn't be deleted.");
  }
}

// ================= Sales > Leads =================
// (Abhishek, 3 Nov 2026) A lead on a Leads tab, with the tab's stages, for
// whoever works in the department
async function sheetLead(id: string) {
  const lead = await prisma.lead.findUnique({
    where: { id },
    select: { id: true, title: true, boardId: true, stageId: true, assignedToId: true, values: true, notes: true, updatedAt: true, stage: { select: { name: true } }, board: { select: { ...OWNED, name: true, slug: true, parent: { select: { leadBank: true } }, stages: { select: { id: true, name: true } }, fields: { select: { id: true, name: true, kind: true, options: { select: { id: true, name: true, color: true } } } } } } },
  });
  return lead?.board.parent?.leadBank ? lead : null;
}

// Which of its market's outreach boards a Leadwell lead is for (lib/leadMarkets)
export async function setLeadOffer(id: string, boardId: string): Promise<Done & { tags?: string[] }> {
  const lead = await sheetLead(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  try {
    const boards = (await portalOf(lead.board.teamId, lead.board.slug))?.children ?? [];
    const offer = await prisma.$transaction((tx) => offerTags(tx, lead.boardId, boards, boardId, (lead.values ?? {}) as Record<string, unknown>));
    if (!offer) return { error: "That board no longer exists. Refresh and try again." };
    return { ...(await setLeadValue(id, offer.fieldId, offer.tags)), tags: offer.tags };
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// Approved (Abhishek, 1 Dec 2026): off Leadwell, to the first stage of the
// outreach board it's for, or of the one chosen as it's approved. It stays
// with whoever has it, so it's on their portal. By them, or Level 1.
export async function approveLead(id: string, boardId?: string): Promise<Done> {
  const lead = await sheetLead(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (lead.stage.name === DEAD_STAGE) return { error: "Restore this lead before approving it." };
  try {
    const boards = (await portalOf(lead.board.teamId, lead.board.slug))?.children ?? [];
    if (!boards.length) return { error: `Add a board to ${lead.board.name} in Outreach first.` };
    const field = lead.board.fields.find((f) => f.kind === "multi" && sameName(f.name, TAGS));
    const tags = field ? (lead.values as Record<string, unknown> | null)?.[field.id] : null;
    const to = boardId ? boards.find((b) => b.id === boardId) : offerFor(Array.isArray(tags) ? (tags as string[]) : [], offersOf(boards, field?.options ?? []));
    return to ? moveLeadTo(id, to.id) : { error: boardId ? "That board no longer exists. Refresh and try again." : `Choose ${offerNames(boards)} first.` };
  } catch (err) {
    return failed(err, "That lead couldn't be approved. Try again.");
  }
}

// Deleted, a lead goes to its tab's Dead leads; restored, back to the tab
export async function setLeadDead(id: string, dead: boolean): Promise<Done> {
  const lead = await sheetLead(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const to = lead.board.stages.find((s) => s.name === (dead ? DEAD_STAGE : SHEET_STAGE));
  if (!to) return { error: "This tab can't hold dead leads. Refresh and try again." };
  if (to.name === lead.stage.name) return {};
  try {
    const done = await withUndo(
      [{ table: "Lead", id }],
      () =>
        prisma.$transaction(async (tx) => {
          const { count } = await tx.lead.updateMany({ where: { id, boardId: lead.boardId, stageId: lead.stageId }, data: { stageId: to.id, stageSince: new Date(), ...edited(who) } });
          if (count) await record(tx, id, who, { kind: "moved", summary: dead ? "Moved to Dead leads" : "Restored from Dead leads", fromStage: lead.stage.name, toStage: to.name });
          return count > 0;
        }),
      { label: dead ? `Moved "${lead.title}" to Dead leads` : `Restored "${lead.title}" from Dead leads` },
    );
    if (!done) return { error: "Someone has just changed or moved this lead. Refresh and try again." };
    return {};
  } catch (err) {
    return failed(err, dead ? "That lead couldn't be deleted." : "That lead couldn't be restored.");
  }
}

// Deleted from Dead leads: gone for good, its record with it
export async function deleteLeadForever(id: string): Promise<Done> {
  const lead = await sheetLead(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  if (lead.stage.name !== DEAD_STAGE) return { error: "Only a lead in Dead leads can be deleted for good." };
  try {
    const { count } = await withUndo([{ table: "Lead", id }], () => prisma.lead.deleteMany({ where: { id, boardId: lead.boardId, stage: { name: DEAD_STAGE } } }));
    if (!count) return { error: "Someone has just changed or moved this lead. Refresh and try again." };
    return {};
  } catch (err) {
    return failed(err, "That lead couldn't be deleted.");
  }
}

// Into another board, at the end of its first stage: an outreach board, or
// a Leads tab, from either (Abhishek, 3 Nov 2026). The same lead (history and
// who found it with it), its properties onto that board's own (lib/leadSheet
// movedValues: nothing is lost). Only if nobody changed it since it was read.
export async function moveLeadTo(id: string, toBoardId: string): Promise<Done> {
  const lead = await prisma.lead.findUnique({
    where: { id },
    select: { id: true, title: true, boardId: true, assignedToId: true, values: true, notes: true, updatedAt: true, stage: { select: { name: true } }, board: { select: { ...OWNED, name: true, parent: { select: { slug: true, leadBank: true } }, fields: { select: { id: true, name: true, kind: true, options: { select: { id: true, name: true } } } } } } },
  });
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  try {
    const to = await prisma.space.findUnique({
      where: { id: toBoardId },
      select: { id: true, teamId: true, kind: true, name: true, slug: true, parent: { select: { slug: true, leadBank: true, children: { where: { kind: "board" }, select: { name: true } } } }, stages: { orderBy: { sortOrder: "asc" }, take: 1, select: { id: true, name: true } }, fields: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, kind: true, options: { select: { id: true, name: true } } } } },
    });
    // any other board of the department (a Podcast lead that belongs with Doctors)
    if (!to || to.kind !== "board" || to.teamId !== lead.board.teamId || to.id === lead.boardId) return { error: "That board no longer exists. Refresh and try again." };
    const first = to.stages[0];
    if (!first) return { error: `${to.name} has no stages yet.` };
    const had = (lead.values ?? {}) as Record<string, unknown>;
    // off Leadwell, the board says which offer it's for; back on its own
    // market's tab, its tag does (lib/leadMarkets)
    const leaving = lead.board.parent?.leadBank && !to.parent?.leadBank;
    const back = to.parent?.leadBank && !lead.board.parent?.leadBank && lead.board.parent?.slug === to.slug;
    const moved = movedValues({ fields: lead.board.fields, values: leaving ? withoutOffers(lead.board.fields, had, to.parent?.children ?? []) : had, notes: lead.notes }, to.fields);
    const done = await withUndo(
      [{ table: "Lead", id }],
      () =>
        prisma.$transaction(async (tx) => {
          const offer = back ? await offerTags(tx, to.id, (await portalOf(lead.board.teamId, to.slug))?.children ?? [], lead.boardId, moved.values) : null;
          const values = await withTabTag(tx, to, offer ? { ...moved.values, [offer.fieldId]: offer.tags } : moved.values);
          const { count } = await tx.lead.updateMany({
            where: { id, boardId: lead.boardId, updatedAt: lead.updatedAt },
            data: { boardId: to.id, stageId: first.id, values: values as Prisma.InputJsonValue, notes: moved.notes, sortOrder: Date.now(), stageSince: new Date(), ...edited(who) },
          });
          const named = (b: { name: string; parent: { leadBank: boolean } | null }) => (b.parent?.leadBank ? `Leads › ${b.name}` : b.name);
          if (count) await record(tx, id, who, { kind: "moved", summary: `Moved from ${named(lead.board)} to ${named(to)}`, fromStage: lead.stage.name, toStage: first.name });
          return count > 0;
        }),
      { label: `Moved "${lead.title}" to ${to.name}` },
    );
    if (!done) return { error: "Someone has just changed or moved this lead. Refresh and try again." };
    revalidatePath("/org", "layout");
    return {};
  } catch (err) {
    return failed(err, "That lead couldn't be moved. Try again.");
  }
}

// A search box's Ask AI (Abhishek, 28 Nov 2026: "integrate the AI"): what
// was typed (a name half remembered, or a description: "the career podcast
// with two women from the UK") and the board's leads, a short line each; it
// answers with the ones meant, best first, at most five. Haiku, metered
// (lib/ai): about 5 cents on the biggest tab (486 leads).
export async function findLeadsWithAI(boardId: string, query: string): Promise<Done & { ids?: string[] }> {
  const q = query.trim().slice(0, 300);
  if (!q) return { ids: [] };
  const space = await spaceOf(boardId);
  if (!space || space.kind !== "board") return { error: "That board no longer exists. Refresh and try again." };
  const who = await whoFor(space.teamId);
  if ("error" in who) return who;
  // only the leads they see (lib/scope leadWhere)
  const board = await prisma.space.findUniqueOrThrow({
    where: { id: boardId },
    select: { fields: { select: { id: true, kind: true, options: { select: { id: true, name: true } } } }, leads: { where: leadWhere(who), select: { id: true, title: true, values: true, vars: true, notes: true, stage: { select: { name: true } } } } },
  });
  if (!board.leads.length) return { ids: [] };
  const lines = board.leads.map((l, i) => `${i + 1}. ${leadLine([...leadTerms({ title: l.title, values: (l.values ?? {}) as Record<string, unknown>, vars: (l.vars ?? {}) as Record<string, unknown>, notes: (l.notes ?? "").slice(0, 120) }, board.fields), l.stage.name])}`);
  try {
    const res = await callClaude({
      feature: "leads",
      model: HAIKU,
      userId: who.id,
      maxTokens: 120,
      system: "You find sales leads from what someone remembers about them. Each line is a lead: its number, then what's known (its name, podcast, people, handles, links, country, notes, stage). Answer with the numbers of the leads they mean, best first, at most 5; none if nothing fits.",
      messages: [{ role: "user", content: `${lines.join("\n")}\n\nThey're looking for: ${q}` }],
      format: { type: "object", properties: { leads: { type: "array", items: { type: "integer" } } }, required: ["leads"], additionalProperties: false },
    });
    const answer = res.content.find((b) => b.type === "text");
    const picked = (JSON.parse(answer && "text" in answer ? answer.text : "{}") as { leads?: number[] }).leads ?? [];
    return { ids: [...new Set(picked)].flatMap((n) => board.leads[n - 1]?.id ?? []).slice(0, 5) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "AI couldn't search just now. Try again." };
  }
}

// ================= Messages =================

const isChannel = (c: string) => MESSAGE_CHANNELS.some((m) => m.kind === c);
async function messageWithBoard(id: string) {
  return prisma.stageMessage.findUnique({
    where: { id },
    select: { id: true, name: true, channel: true, subject: true, body: true, note: true, stageId: true, stage: { select: { name: true, boardId: true, board: { select: { teamId: true } } } } },
  });
}

// A new message template on a stage, written in full, for anyone working
// the board. Left unnamed, it's named after where it's sent ("Email 2").
export async function createMessage(stageId: string, name: string, channel: string, subject = "", body = "", note = ""): Promise<Done & { message?: MessageData }> {
  const stage = await boardOfStage(stageId);
  if (!stage) return { error: "That stage no longer exists." };
  const denied = await templateEditor(stage.board.teamId);
  if (denied) return denied;
  if (!isChannel(channel)) return { error: "Pick where it's sent." };
  if (!String(body ?? "").trim()) return { error: "Write the message first." };
  const label = MESSAGE_CHANNELS.find((c) => c.kind === channel)!.label;
  const count = await prisma.stageMessage.count({ where: { stageId, channel } });
  const n = cleanName(String(name ?? "").trim() || `${label} ${count + 1}`, "the message a name");
  if (typeof n !== "string") return n;
  try {
    const last = await prisma.stageMessage.aggregate({ where: { stageId }, _max: { sortOrder: true } });
    const m = await withUndo(
      (made) => [{ table: "StageMessage", id: made.id }],
      () =>
        prisma.stageMessage.create({
          data: { stageId, name: n, channel, subject: String(subject ?? "").slice(0, 300), body: String(body).slice(0, 20_000), note: String(note ?? "").trim().slice(0, 500), sortOrder: (last._max.sortOrder ?? 0) + 1 },
          select: { id: true, stageId: true, name: true, channel: true, subject: true, body: true, note: true },
        }),
    );
    return { message: m };
  } catch (err) {
    return failed(err, "That message couldn't be added.");
  }
}

// The stage's wording, for every lead that hasn't sent it yet (sent ones
// keep exactly what went out)
export async function updateMessage(id: string, patch: { name?: string; channel?: string; subject?: string; body?: string; note?: string }): Promise<Done> {
  const m = await messageWithBoard(id);
  if (!m) return { error: "That message no longer exists." };
  const denied = await templateEditor(m.stage.board.teamId);
  if (denied) return denied;
  const data: { name?: string; channel?: string; subject?: string; body?: string; note?: string } = {};
  if (patch.name != null) {
    const n = cleanName(patch.name, "the message a name");
    if (typeof n !== "string") return n;
    data.name = n;
  }
  if (patch.channel != null) {
    if (!isChannel(patch.channel)) return { error: "Pick where it's sent." };
    data.channel = patch.channel;
  }
  if (patch.subject != null) data.subject = String(patch.subject).slice(0, 300);
  if (patch.body != null) data.body = String(patch.body).slice(0, 20_000);
  if (patch.note != null) data.note = String(patch.note).trim().slice(0, 500);
  try {
    await withUndo([{ table: "StageMessage", id }], () => prisma.stageMessage.update({ where: { id }, data }), { depth: 0 });
    return {};
  } catch (err) {
    return failed(err, "That message couldn't be saved.");
  }
}

export async function deleteMessage(id: string, reason: string): Promise<Done> {
  const m = await messageWithBoard(id);
  if (!m) return { error: "That message no longer exists." };
  const who = await whoFor(m.stage.board.teamId, true);
  if ("error" in who) return who;
  const r = cleanReason(reason);
  if (typeof r !== "string") return r;
  try {
    const bin = randomUUID();
    await withUndo(
      [{ table: "StageMessage", id }, { table: "SpaceTrash", id: bin }],
      () =>
        prisma.$transaction(async (tx) => {
          await trash(tx, who, { id: bin, teamId: m.stage.board.teamId, spaceId: m.stage.boardId, kind: "message", title: `${m.stage.name}: ${m.name}`, data: m, reason: r });
          await tx.stageMessage.delete({ where: { id } });
        }),
      { depth: 0, label: `Deleted message "${m.name}"` },
    );
    return {};
  } catch (err) {
    return failed(err, "That message couldn't be deleted.");
  }
}

// One of a lead's message details ("Guest"), used by every message it sends
export async function setLeadVar(id: string, name: string, value: string): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const key = String(name ?? "").trim().slice(0, 60);
  if (!key) return { error: "That detail has no name." };
  const v = String(value ?? "").trim().slice(0, 2000);
  try {
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        !v
          ? prisma.$executeRaw`UPDATE "Lead" SET "vars" = "vars" - ${key}::text, "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "vars" = jsonb_set(coalesce("vars", '{}'::jsonb), ARRAY[${key}::text], ${JSON.stringify(v)}::jsonb, true), "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`,
      { depth: 0 },
    );
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// After a reply (lib/space AFTER): what they wrote back and where, or the day
// to reach out again once parked. A new day is reminded of afresh.
export async function setLeadAfter(id: string, key: string, value: string): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const v = String(value ?? "").trim();
  const ok =
    REPLY_KEY.test(key) ? (key.startsWith(AFTER.replyOn) ? ["", "email", "instagram", "linkedin"].includes(v) : v.length <= (key.startsWith("reply:from") || key.startsWith("reply:who") ? 200 : 20000)) : key === AFTER.until ? v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v) : false;
  if (!ok) return { error: "That couldn't be saved." };
  // a day that's gone would be reminded of straight away (30 Nov 2026)
  if (key === AFTER.until && v && v <= istDay(new Date())) return { error: "Pick a day from tomorrow on." };
  const drop = key === AFTER.until ? [key, AFTER.told] : [key];
  try {
    await withUndo(
      [{ table: "Lead", id }],
      () =>
        !v
          ? prisma.$executeRaw`UPDATE "Lead" SET "vars" = "vars" - ${drop}::text[], "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`
          : prisma.$executeRaw`UPDATE "Lead" SET "vars" = jsonb_set(coalesce("vars", '{}'::jsonb) - ${drop}::text[], ARRAY[${key}::text], ${JSON.stringify(v)}::jsonb, true), "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`,
      { depth: 0 },
    );
    // put off to a later day: the reminder it has now goes at once, not overnight
    if (key === AFTER.until && v) await prisma.$executeRaw`DELETE FROM "Notice" WHERE id = (SELECT vars->>${AFTER.notice} FROM "Lead" WHERE id = ${id})`;
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// One message rewritten for this lead alone (or one person on it: "msgId@c2");
// null goes back to the template. `keep`: when the copy taken off was the
// lead's, shared by its people, the other people's keys, which keep it as
// their own (one person put back, the others unchanged). The stage's
// template changing later leaves a copy as it is.
export async function setLeadDraft(id: string, messageId: string, draft: { subject: string; body: string } | null, keep: string[] = []): Promise<Done> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const key = String(messageId ?? "");
  if (!key) return { error: "That message no longer exists." };
  // only the same message's keys, for its people
  const message = key.split(/[#@]/)[0];
  const others = (Array.isArray(keep) ? keep : []).map(String).filter((k) => k.includes("@") && k.split(/[#@]/)[0] === message).slice(0, 50);
  try {
    if (!draft && others.length) {
      const row = await prisma.lead.findUnique({ where: { id }, select: { drafts: true } });
      const drafts = { ...((row?.drafts ?? {}) as Record<string, Prisma.InputJsonValue>) };
      const was = drafts[key];
      if (was) for (const k of others) drafts[k] ??= was;
      delete drafts[key];
      await withUndo([{ table: "Lead", id }], () => prisma.lead.update({ where: { id }, data: { drafts, editedByName: who.name, editedAt: new Date() } }), { depth: 0 });
    } else if (!draft) await withUndo([{ table: "Lead", id }], () => prisma.$executeRaw`UPDATE "Lead" SET "drafts" = "drafts" - ${key}::text, "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`, { depth: 0 });
    else {
      const body = String(draft.body ?? "").slice(0, 20_000);
      if (!body.trim()) return { error: "The message can't be empty." };
      const v = { subject: String(draft.subject ?? "").slice(0, 300), body };
      await withUndo([{ table: "Lead", id }], () => prisma.$executeRaw`UPDATE "Lead" SET "drafts" = jsonb_set(coalesce("drafts", '{}'::jsonb), ARRAY[${key}::text], ${JSON.stringify(v)}::jsonb, true), "updatedAt" = now(), "editedByName" = ${who.name}, "editedAt" = now() WHERE id = ${id}`, { depth: 0 });
    }
    return {};
  } catch (err) {
    return failed(err, "That couldn't be saved.");
  }
}

// ================= Reading =================

// A lead's write-up and its record, newest first, for its page
export async function getLeadDetails(id: string): Promise<Done & { notes?: string; events?: LeadEventData[]; sent?: SentData[]; prepared?: Prepared }> {
  const lead = await leadWithBoard(id);
  if (!lead) return { error: NO_LEAD };
  const who = await whoForLead(lead);
  if ("error" in who) return who;
  const [full, events, sent] = await Promise.all([
    prisma.lead.findUnique({ where: { id }, select: { notes: true, drafts: true, openers: true } }),
    prisma.leadEvent.findMany({ where: { leadId: id, kind: { in: ["created", "moved", "restored", "assigned"] } }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.sentMessage.findMany({ where: { leadId: id }, orderBy: { sentAt: "desc" } }),
  ]);
  return {
    notes: full?.notes ?? "",
    prepared: { drafts: (full?.drafts ?? {}) as Prepared["drafts"], openers: (Array.isArray(full?.openers) ? full.openers : []) as Prepared["openers"] },
    events: events.map((e) => ({ id: e.id, kind: e.kind, summary: e.summary, fromStage: e.fromStage, toStage: e.toStage, reason: e.reason, byName: e.byName, createdAt: e.createdAt.toISOString() })),
    sent: sent.map((m) => ({ id: m.id, messageId: m.messageId, stageName: m.stageName, name: m.name, channel: m.channel, subject: m.subject, body: m.body, byName: m.byName, sentAt: m.sentAt.toISOString() })),
  };
}

