import { createHash } from "crypto";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEVELOPER } from "@/lib/scope";
import { portalOf } from "@/lib/leadMarkets";
import { DEAD_STAGE, offersOf, SHEET_STAGE, TAGS, type OutreachBoard, type SheetData, type SheetLead } from "@/lib/leadSheet";
import { dayOf, emailStarts, isDead, leadEmails, mailOpens, outreachStart, phaseKey, reachedByDay, reachOutDays, type Approval, type BoardData, type Contact, type FieldKind, type Mark, type Person, type Platform, type SpaceCard, type SpaceKind, readMarks, NO_CONTACT, uniqueSlug } from "@/lib/space";

// Reading a department's pages for the server components that show them
// (org/[slug] and org/[slug]/[...path]). Access is checked by the pages, and
// whose leads are read is always theirs to say (Whose: lib/scope leadWhere,
// or one person's, on their portal).
type Whose = Prisma.LeadWhereInput;

export type SpaceNode = { id: string; teamId: string; parentId: string | null; kind: SpaceKind; name: string; slug: string; leadBank: boolean };

const NODE = { id: true, teamId: true, parentId: true, kind: true, name: true, slug: true, leadBank: true } as const;

// The pages a path names under a department: ["podcast"] →
// [Podcast]. null if any step doesn't exist, or it goes past a
// portal (boards are picked on the portal's page, not by path).
export async function resolvePath(teamId: string, path: string[]): Promise<SpaceNode[] | null> {
  if (!path.length || path.length > 2) return null;
  const trail: SpaceNode[] = [];
  let parentId: string | null = null;
  for (const slug of path) {
    const node: SpaceNode | null = (await prisma.space.findFirst({ where: { teamId, parentId, slug, kind: { in: ["section", "portal"] } }, select: NODE })) as SpaceNode | null;
    if (!node) return null;
    trail.push(node);
    parentId = node.id;
  }
  return trail;
}

// A page's sections or portals as cards, with what each holds
export async function childCards(teamId: string, parentId: string | null, base: string, whose: Whose): Promise<SpaceCard[]> {
  const leads = { select: { leads: { where: whose } } };
  const rows = await prisma.space.findMany({
    where: { teamId, parentId, kind: { in: ["section", "portal"] } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, kind: true, name: true, slug: true, _count: { select: { children: true } }, children: { select: { _count: leads, children: { select: { _count: leads } } } } },
  });
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as SpaceKind,
    name: r.name,
    slug: r.slug,
    href: `${base}/${r.slug}`,
    children: r._count.children,
    // a portal's boards' leads; a section's, its portals' boards'
    leads: r.children.reduce((n, c) => n + c._count.leads + c.children.reduce((m, b) => m + b._count.leads, 0), 0),
  }));
}

// A portal's boards, for its tabs
// How many leads each Leads tab has collected, the dead ones apart (Abhishek, 20 Nov 2026)
export async function sheetCounts(boardIds: string[], whose: Whose): Promise<Record<string, number>> {
  const rows = await prisma.lead.groupBy({ by: ["boardId"], where: { AND: [whose, { boardId: { in: boardIds }, stage: { name: { not: DEAD_STAGE } } }] }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.boardId, r._count._all]));
}

export async function boardsOf(portalId: string) {
  return prisma.space.findMany({ where: { parentId: portalId, kind: "board" }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, slug: true } });
}

// Everything a board shows: its stages, properties (with their tags) and
// leads. The write-up and record load when a lead is opened.
// A tracked email's key on the live line (scripts/realtime.ts sends its opens
// as they change, under left(md5(id), 12)): never its id, which is in its
// pixel's and links' addresses, as anyone with the public key hears the line
const mailKey = (id: string) => createHash("md5").update(id).digest("hex").slice(0, 12);

export async function loadBoard(boardId: string, whose: Whose): Promise<BoardData | null> {
  // when it was read: a live change to an email's opens from before is in it already
  const at = Date.now();
  const board = await prisma.space.findFirst({
    where: { id: boardId, kind: "board" },
    select: {
      id: true,
      name: true,
      slug: true,
      stages: {
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, color: true, role: true, messages: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, channel: true, subject: true, body: true, note: true } } },
      },
      fields: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, kind: true, onCard: true, pins: true, required: true, options: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true } } } },
      leads: {
        where: whose,
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          title: true,
          stageId: true,
          sortOrder: true,
          values: true,
          vars: true,
          marks: true,
          picks: true,
          approvals: true,
          sentFrom: true,
          assignedByName: true,
          assignedAt: true,
          stageSince: true,
          createdAt: true,
          editedByName: true,
          editedAt: true,
          createdBy: { select: { id: true, name: true } },
          assignedTo: { select: { id: true, name: true } },
          // where it has been (and when): whether it was ever reached out to, and on what
          events: { where: { kind: { in: ["created", "moved"] } }, select: { kind: true, fromStage: true, toStage: true, createdAt: true }, orderBy: { createdAt: "asc" } },
        },
      },
    },
  });
  if (!board) return null;
  // Email, whatever its stage, from the sales inbox (whichever computer sent
  // it) and the mail tracker: what went to each address since it was put on
  // the lead (lib/space emailStarts), those emails' opens, and what they wrote
  // back after (a person, not a bounce or an auto-reply) in a conversation we
  // emailed them in: a fresh email of theirs isn't a reply (Abhishek, 26 Oct
  // 2026). Emails from before aren't its outreach.
  const leadAddresses = new Map(board.leads.map((l) => [l.id, leadEmails(l.values)]));
  const all = [...new Set([...leadAddresses.values()].flat())];
  const [sentTo, tracked, heard, aliases] = await Promise.all([
    prisma.mailMessage.findMany({ where: { outgoing: true, to: { in: all } }, select: { to: true, from: true, at: true, threadId: true } }),
    prisma.trackedMail.findMany({ where: { to: { in: all } }, select: { id: true, to: true, from: true, sentAt: true, opens: true, bouncedAt: true } }),
    prisma.mailMessage.findMany({ where: { outgoing: false, auto: false, from: { in: all } }, select: { from: true, at: true, threadId: true }, orderBy: { at: "asc" } }),
    // the addresses emails go out from, latest first: what "From" offers.
    // Grouped in the database: Prisma's `distinct` read every tracked email
    // to find them, on every board load
    prisma.$queryRaw<{ from: string }[]>`select "from" from "TrackedMail" group by "from" order by max("sentAt") desc limit 30`,
  ]);
  const contactFields = board.fields.filter((f) => f.kind === "contacts").map((f) => f.id);
  const contactsOf = (values: unknown) => contactFields.flatMap((id) => {
    const v = (values as Record<string, unknown> | null)?.[id];
    return Array.isArray(v) ? (v as Contact[]) : [];
  });
  // each address's emails, once: a lead reads only its own addresses' rows,
  // in the order the whole list had them, rather than every lead scanning
  // every email on the board (4 Dec 2026, the server's time on big boards)
  const byAddress = <T,>(rows: T[], key: (r: T) => string) => {
    const m = new Map<string, { r: T; i: number }[]>();
    rows.forEach((r, i) => {
      const list = m.get(key(r));
      if (list) list.push({ r, i });
      else m.set(key(r), [{ r, i }]);
    });
    return (addresses: string[]) => addresses.flatMap((a) => m.get(a) ?? []).sort((a, b) => a.i - b.i).map((x) => x.r);
  };
  const sentToOf = byAddress(sentTo, (m) => m.to);
  const trackedOf = byAddress(tracked, (t) => t.to);
  const heardOf = byAddress(heard, (h) => h.from);
  const emailOf = (l: (typeof board.leads)[number]) => {
    const mine = [...new Set(leadAddresses.get(l.id) ?? [])];
    const starts = emailStarts(l.values, l.createdAt);
    const counts = (address: string, at: Date) => mine.includes(address) && at.getTime() >= (starts.get(address) ?? Infinity);
    const ours = sentToOf(mine).filter((m) => counts(m.to, m.at));
    const out = ours.map((m) => m.at);
    const mails = trackedOf(mine).filter((t) => counts(t.to, t.sentAt));
    const theirs = heardOf(mine);
    const first = [...out, ...mails.map((t) => t.sentAt)].sort((a, b) => +a - +b)[0] ?? null;
    // theirs, in a conversation we wrote to that same address in
    const answers = (h: (typeof heard)[number]) => counts(h.from, h.at) && !!first && h.at > first && ours.some((m) => m.threadId === h.threadId && m.to === h.from && m.at < h.at);
    const reply = first && theirs.find(answers);
    // the day it was on when the reply came: its last move before, else where it is
    const moved = reply ? l.events.filter((e) => e.createdAt <= reply.at).pop()?.toStage : null;
    const stage = board.stages.find((s) => (moved ? s.name === moved : s.id === l.stageId)) ?? board.stages.find((s) => s.id === l.stageId);
    // who wrote back (each contact once, in the order they did): its name
    // from the lead's contacts, else the address
    const repliers = [...new Set(theirs.filter(answers).map((h) => h.from))];
    const nameOf = (address: string) => contactsOf(l.values).find((c) => c.channels?.some((ch) => ch.value?.trim().toLowerCase() === address))?.name?.trim() || address;
    // where each person's emails went out from (Abhishek, 10 Nov 2026): set by
    // hand, else the address the latest one to them was sent from, as the
    // mail tracker and the sales inbox saw it
    const set = (l.sentFrom ?? {}) as Record<string, string>;
    const latestFrom = (to: string[]) =>
      [...mails.map((t) => ({ to: t.to, from: t.from, at: t.sentAt })), ...ours.map((m) => ({ to: m.to, from: m.from, at: m.at }))]
        .filter((m) => to.includes(m.to) && m.from)
        .sort((a, b) => +b.at - +a.at)[0]?.from ?? null;
    const people = contactsOf(l.values);
    const sentFrom = Object.fromEntries(
      [...people.map((c) => [c.id, (c.channels ?? []).filter((ch) => ch.kind === "email").map((ch) => ch.value.trim().toLowerCase())] as const), [NO_CONTACT, mine] as const].flatMap(([key, to]) => {
        const email = set[key] || latestFrom(to);
        return email ? [[key, { email, auto: !set[key] }]] : [];
      }),
    );
    // its tracked emails: the opens (lib/space mailOpens), and what an open
    // page needs to take the next ones live (liveEmail)
    const sends = mails.map((t) => ({ k: mailKey(t.id), to: t.to, by: nameOf(t.to), opens: t.opens, bounced: !!t.bouncedAt }));
    return {
      sent: !!first,
      sentFrom,
      email: {
        sent: !!first,
        tracked: mails.length > 0,
        ...mailOpens(sends, !!reply),
        replied: reply && stage ? { ...({ day: phaseKey(stage), at: reply.at.toISOString() } satisfies Mark), by: repliers.map(nameOf).join(", "), address: repliers.join(", ") } : null,
        ...(sends.length ? { mails: sends, at } : {}),
      },
    };
  };
  const messages = board.stages.flatMap((s) => s.messages.map((m) => ({ ...m, stageId: s.id })));
  // reached out: it has been in Ready to reach out, a day, or a stage after
  // them (but Dead), by the stage names its record kept
  const start = outreachStart(board.stages);
  const reachedNames = new Set(start < 0 ? [] : board.stages.slice(start).filter((s) => !isDead(s.name)).map((s) => s.name));
  const reached = (names: (string | null)[]) => start >= 0 && names.some((n) => !!n && (reachedNames.has(n) || dayOf(n) != null));
  return {
    id: board.id,
    name: board.name,
    slug: board.slug,
    stages: board.stages.map((s) => ({ id: s.id, name: s.name, color: s.color, role: s.role })),
    messages,
    fields: board.fields.map((f) => ({ ...f, kind: f.kind as FieldKind })),
    // the tracker's sending addresses, then any typed in by hand
    senders: [...new Set([...aliases.map((a) => a.from), ...board.leads.flatMap((l) => Object.values((l.sentFrom ?? {}) as Record<string, string>))].filter(Boolean))],
    leads: board.leads.map((l) => {
      const { sent, email, sentFrom } = emailOf(l);
      const stageName = board.stages.find((s) => s.id === l.stageId)?.name ?? null;
      return {
      id: l.id,
      title: l.title,
      stageId: l.stageId,
      sortOrder: l.sortOrder,
      createdBy: l.createdBy,
      assignedTo: l.assignedTo,
      assignedByName: l.assignedByName,
      assignedAt: l.assignedAt?.toISOString() ?? null,
      values: (l.values ?? {}) as Record<string, unknown>,
      vars: (l.vars ?? {}) as Record<string, string>,
      email,
      // by contact; marks from before 17 Oct 2026 go to the first contact
      marks: readMarks(l.marks, contactsOf(l.values)[0]?.id ?? NO_CONTACT),
      reachedOn: [...(start >= 0 && sent ? (["email"] as Platform[]) : []), ...reachedByDay({ stages: board.stages, messages }, [stageName, ...l.events.map((e) => e.toStage)])],
      picks: (l.picks ?? {}) as Record<string, string>,
      approvals: (l.approvals ?? {}) as Record<string, Approval>,
      sentFrom,
      reachOuts: reachOutDays(l.events, stageName),
      reached: reached([stageName, ...l.events.map((e) => e.toStage)]) || (start >= 0 && sent),
      stageSince: l.stageSince.toISOString(),
      createdAt: l.createdAt.toISOString(),
      editedByName: l.editedByName,
      editedAt: l.editedAt?.toISOString() ?? null,
      };
    }),
  };
}

// Who a lead can be given to: on staff, and in the department (or Level 1)
export async function peopleOf(teamId: string): Promise<Person[]> {
  return prisma.user.findMany({
    where: { employment: { not: "former" }, OR: [{ role: "admin" }, { email: "abhishek@easeus.media" }, { departments: { some: { id: teamId } } }] },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
}

// Whose outreach Level 1 goes through (Abhishek, 1 Dec 2026): each of
// Sales' own people, by name, with every market under them. Leads with
// nobody in Sales (Level 1's own, nobody's, someone's who has left) are kept
// together for Level 1 to give out, while there are any. The slug is its
// step in the address (…/outreach/<person>/podcast); id null: To assign.
export type Owner = { id: string | null; name: string; slug: string };
export const ownersOf = cache(async (teamId: string): Promise<Owner[]> => {
  const [people, held] = await Promise.all([
    prisma.user.findMany({
      where: { employment: { not: "former" }, role: { not: "admin" }, email: { not: DEVELOPER }, departments: { some: { id: teamId } } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    prisma.lead.groupBy({ by: ["assignedToId"], where: { board: { teamId, parent: { leadBank: false } } } }),
  ]);
  const owners = people.reduce<Owner[]>((out, p) => [...out, { ...p, slug: uniqueSlug(p.name, out.map((o) => o.slug)) }], []);
  return held.some((h) => !people.some((p) => p.id === h.assignedToId)) ? [...owners, { id: null, name: "To assign", slug: uniqueSlug("To assign", owners.map((o) => o.slug)) }] : owners;
});
// whose a lead is, by who it's assigned to
export const ownerOf = (owners: Owner[], assignedToId: string | null | undefined): Owner | undefined => owners.find((o) => o.id && o.id === assignedToId) ?? owners.find((o) => !o.id);
// and one of theirs' leads
export function ownedBy(owner: Owner, owners: Owner[]): Whose {
  return owner.id ? { assignedToId: owner.id } : { OR: [{ assignedToId: null }, { assignedToId: { notIn: owners.flatMap((o) => o.id ?? []) } }] };
}

// Sales' markets under a section (Outreach): each portal as a card listing
// its boards, with how many of these leads are on each. `to`: one set of
// cards for each owner, under their own address; none: the viewer's own.
export async function marketCards(teamId: string, parentId: string, base: string, whose: Whose, to?: { owners: Owner[]; all: Owner[] }): Promise<{ owner: Owner | null; cards: SpaceCard[] }[]> {
  const [portals, counts] = await Promise.all([
    prisma.space.findMany({
      where: { teamId, parentId, kind: "portal", leadBank: false },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, slug: true, children: { where: { kind: "board" }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, slug: true } } },
    }),
    prisma.lead.groupBy({ by: ["boardId", "assignedToId"], where: { AND: [whose, { board: { teamId, parent: { parentId } } }] }, _count: { _all: true } }),
  ]);
  return (to?.owners ?? [null]).map((owner) => {
    const mine = to ? counts.filter((c) => ownerOf(to.all, c.assignedToId) === owner) : counts;
    const cards = portals.map((p): SpaceCard => {
      const href = `${base}/${owner ? `${owner.slug}/` : ""}${p.slug}`;
      const boards = p.children.map((b) => ({ id: b.id, name: b.name, href: `${href}?board=${b.slug}`, leads: mine.reduce((n, c) => n + (c.boardId === b.id ? c._count._all : 0), 0) }));
      return { id: p.id, kind: "portal", name: p.name, slug: p.slug, href, children: boards.length, leads: boards.reduce((n, b) => n + b.leads, 0), boards };
    });
    // every market for each of Sales' people; to give out, only those with some
    return { owner, cards: owner && !owner.id ? cards.filter((c) => c.leads) : cards };
  });
}

// The leads put in Leadwell: the ones still there (Dead leads too) and the
// ones since moved on to outreach, which were made there or left from there
// (its record says so)
export const uploadedTo = (teamId: string): Whose => ({
  board: { teamId },
  OR: [
    { board: { parent: { leadBank: true } } },
    { events: { some: { OR: [{ kind: "created", toStage: SHEET_STAGE }, { kind: "moved", summary: { startsWith: "Moved from Leads ›" } }] } } },
  ],
});
// the ones moved on from a Leadwell tab to its own outreach portal (Podcast
// to Podcast), so Level 1's counts there are of everything uploaded
export type MovedOn = { by: { id: string; name: string }; at: string };
export async function movedOn(teamId: string, tab: string): Promise<MovedOn[]> {
  const rows = await prisma.lead.findMany({ where: { AND: [uploadedTo(teamId), { board: { parent: { leadBank: false, slug: tab } } }] }, select: { createdAt: true, createdBy: { select: { id: true, name: true } } } });
  return rows.map((r) => ({ by: r.createdBy, at: r.createdAt.toISOString() }));
}
// How many each person has uploaded, in all and in the last 24 hours
export async function uploadsBy(teamId: string): Promise<Map<string, { all: number; day: number }>> {
  const uploaded = uploadedTo(teamId);
  const by = (where: Whose) => prisma.lead.groupBy({ by: ["createdById"], where, _count: { _all: true } });
  const [all, day] = await Promise.all([by(uploaded), by({ AND: [uploaded, { createdAt: { gte: new Date(Date.now() - 86_400_000) } }] })]);
  const recent = new Map(day.map((r) => [r.createdById, r._count._all]));
  return new Map(all.map((r) => [r.createdById, { all: r._count._all, day: recent.get(r.createdById) ?? 0 }]));
}

// For the sidebar: each department's sections, and each section's portals
export async function spaceTree(teamIds: string[]) {
  if (!teamIds.length) return [];
  return prisma.space.findMany({
    where: { teamId: { in: teamIds }, kind: { in: ["section", "portal"] } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, teamId: true, parentId: true, kind: true, name: true, slug: true },
  });
}

// Every page of a kind in the department, to start a new one as a copy of:
// "Podcast (Outreach)", "Dream 156 Podcasts (Core Offer) (Podcast)". Never
// Sales > Leads or its tabs: a copy of one would be neither.
export async function templatesOf(teamId: string, kind: SpaceKind) {
  const rows = await prisma.space.findMany({
    where: { teamId, kind },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, leadBank: true, parent: { select: { name: true, leadBank: true } } },
  });
  return rows.filter((r) => !r.leadBank && !r.parent?.leadBank).map((r) => ({ id: r.id, name: r.parent ? `${r.name} (${r.parent.name})` : r.name }));
}

// A Leads tab as its spreadsheet (Sales > Leads, 3 Nov 2026): the leads still
// on it, newest first.
export async function loadSheet(boardId: string, whose: Whose): Promise<SheetData | null> {
  const board = await prisma.space.findFirst({
    where: { id: boardId, kind: "board", parent: { leadBank: true } },
    select: {
      id: true,
      teamId: true,
      name: true,
      slug: true,
      fields: {
        where: { OR: [{ kind: { in: ["contacts", "links"] } }, { kind: "multi", name: { equals: TAGS, mode: "insensitive" } }] },
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, kind: true, onCard: true, required: true, pins: true, options: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true } } },
      },
    },
  });
  if (!board) return null;
  const [leads, portal, pictures] = await Promise.all([
    prisma.lead.findMany({
      where: { AND: [whose, { boardId }] },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        values: true,
        notes: true,
        createdAt: true,
        editedByName: true,
        editedAt: true,
        createdBy: { select: { id: true, name: true } },
        stage: { select: { name: true } },
      },
    }),
    // its market's outreach boards, one of which each lead is for (lib/leadMarkets)
    portalOf(board.teamId, board.slug),
    // each lead's picture alone, never the rest of its channel (YouTube's is a
    // link; an Instagram one is kept small): lib/leadChannel fillLeadPictures
    prisma.$queryRaw<{ id: string; pic: string | null }[]>`SELECT id, coalesce(channel->'avatars'->>'youtube', channel->'avatars'->>'instagram', channel->>'avatar') AS pic FROM "Lead" WHERE "boardId" = ${boardId} AND channel IS NOT NULL`,
  ]);
  const pictureOf = new Map(pictures.map((p) => [p.id, p.pic]));
  const of = (values: unknown, ids: string[]) => ids.flatMap((id) => {
    const v = (values as Record<string, unknown> | null)?.[id];
    return Array.isArray(v) ? v : [];
  });
  const ids = (kind: string) => board.fields.filter((f) => f.kind === kind).map((f) => f.id);
  const tagsField = board.fields.find((f) => f.kind === "multi") ?? null;
  const rows: SheetLead[] = leads.map((l) => ({
      id: l.id,
      title: l.title,
      contacts: of(l.values, ids("contacts")),
      links: of(l.values, ids("links")),
      notes: l.notes,
      createdBy: l.createdBy,
      createdAt: l.createdAt.toISOString(),
      editedByName: l.editedByName,
      editedAt: l.editedAt?.toISOString() ?? null,
      dead: l.stage.name === DEAD_STAGE,
      picture: pictureOf.get(l.id) ?? null,
      tags: tagsField ? ((l.values as Record<string, unknown> | null)?.[tagsField.id] as string[] | undefined)?.filter((t) => typeof t === "string") ?? [] : [],
  }));
  return {
    id: board.id,
    name: board.name,
    slug: board.slug,
    contactsField: board.fields.find((f) => f.kind === "contacts")?.id ?? null,
    linksField: board.fields.find((f) => f.kind === "links")?.id ?? null,
    tagsField: tagsField ? { ...tagsField, kind: "multi" } : null,
    offers: offersOf(portal?.children ?? [], tagsField?.options ?? []),
    leads: rows,
  };
}

// Where a lead can be moved (Abhishek, 3 Nov 2026): every board of the
// department with a stage to land in, under its portal (Podcast, Doctors),
// the Leads tabs under "Leads"
export async function moveTargets(teamId: string): Promise<OutreachBoard[]> {
  const rows = await prisma.space.findMany({
    where: { teamId, kind: "board" },
    orderBy: [{ parent: { sortOrder: "asc" } }, { sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, parent: { select: { name: true, leadBank: true } }, stages: { take: 1, select: { id: true } } },
  });
  const all = rows.filter((r) => r.stages.length).map((r) => ({ id: r.id, name: r.name, portal: r.parent?.leadBank ? "Leads" : (r.parent?.name ?? "") }));
  // the outreach portals first, then Leads
  return [...all.filter((b) => b.portal !== "Leads"), ...all.filter((b) => b.portal === "Leads")];
}
