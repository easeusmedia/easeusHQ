import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEPT, DEVELOPER, isFounder, leadWhere, seesLead, setsUp, worksDepartment, type Viewer } from "@/lib/scope";
import { cleanValue, dayOf, isDead, isFieldKind, NEEDS_CONTACT, outreachStart, personOpeners, reachable, type Contact, type FieldKind, type LinkValue, type Opener } from "@/lib/space";
import { AlreadyThere, channelsOfValues, linkKind, sameChannel, sameLine, takeTurns, type SameLead } from "@/lib/leadDupes";
import {
  addOption,
  assignLead,
  createMessage,
  createStage,
  deleteLead,
  deleteMessage,
  deleteOption,
  deleteSpace,
  deleteStage,
  moveLead,
  orderStages,
  renameField,
  renameLead,
  renameOption,
  renameSpace,
  renameStage,
  setFieldFlags,
  setLeadDraft,
  setLeadNotes,
  setLeadValue,
  setLeadVar,
  updateMessage,
} from "@/app/(workspace)/org/space/actions";
import type { ChannelStats } from "@/lib/channelStats";
import { channelsIn } from "@/lib/leadSheet";
import { withTabTag } from "@/lib/leadTags";
import { haystack, leadTerms, searchLeads } from "@/lib/leadSearch";
import { viaClaude } from "@/lib/viewer";
import { ToolError, type ServerInfo, type Tool } from "./protocol";

// What someone's Claude can do on the Sales dashboard through its
// connection (app/api/mcp): read the boards and their leads, add prepared
// leads in bulk, and change or move one. Every write goes through the same
// actions the app uses, as the person the key belongs to, so the rules
// (stage moves need a reason, tags come from the list) and the records hold.
// Sales only for now (Abhishek, 17 Oct 2026). Templates and the boards
// themselves can be changed too. Whoever has it connected can make any of
// these changes (Abhishek, 1 Dec 2026; lib/viewer viaClaude), on the leads
// they can see; only Level 1 deletes, into the board's bin (24 Nov 2026).

type Acting = Viewer & { name: string };

export const INFO: ServerInfo = {
  name: "Easeus HQ",
  version: "1",
  instructions: [
    "Easeus HQ's Sales dashboard: boards of leads (doctors, podcasts). Each lead sits on a stage (Dream list, Ready to reach out, Day 1 to Day 8, Replied...) and has fields, the people to write to, links, and the emails written for it.",
    "Two kinds of board (list_boards says which): lead databases (Leads › Podcast, Leads › Doctors...), where the leads the team finds are collected, each with its people (name, designation, their links, emails and numbers), its own links and notes; and outreach boards (Outreach › Podcast › Amplifier...), where leads are reached out to day by day. New leads found go into a lead database with add_leads; the team moves them on to outreach from there.",
    "Start with list_boards: each board's id, stages, fields with their tags, message templates (by id) and the people leads can be assigned to. Then find_leads and get_lead to read, add_leads to put prepared leads on a board (up to 50 a call; they land in the first stage, Dream list, and the team moves them on; none can start in Ready to reach out or later, only before it or in Dead, since a lead goes into Ready to reach out once every message is approved), update_lead to change one, move_lead to move one.",
    "Values go by field name (or id). Tags by name. People as { name, role, email, linkedin, instagram, facebook, youtube, x, website, phone }, or any of their links and handles in links (each filed by what it is). role is their designation (CEO, Founder, Host...). A lead's opener emails as [{ label, drafts: { <message id or name>: { subject, body } } }], the main opener first, backups after.",
    "update_templates changes a board's message templates (the wording every lead starts from) or adds one; update_board renames the board, its stages, fields and tags, adds stages or puts them in order; add_tag adds a tag. Anyone with this connection can use every tool here except delete, whatever their level.",
    "Only Level 1 can delete (delete): a lead, a message template, a stage, a tag or an empty board. It goes to the board's bin with the reason given, and can be put back from the app.",
    "Each person's leads are their own, on every board: Level 1 sees everyone's, anyone else only theirs (counts too). A lead they add is theirs unless assigned_to gives it to someone else, which anyone can do: with add_leads, or with update_lead for a lead they can see. Once given, only its new person and Level 1 can see or change it, so for anyone else it can't be found from here any more; that isn't an error. A lead database and the outreach portal of the same name are one market (Podcast, Doctors): a lead's tag named after one of that portal's boards (Core, Amplifier) is the board it goes to, at its first stage, once the team approves it in the app. A duplicate that's someone else's is reported only as already registered to someone else.",
    "A lead is never moved or deleted unless asked.",
  ].join("\n"),
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
// a channel read without its pictures (data URLs Claude can't use, thousands of tokens each)
const withoutPictures = (c: ChannelStats) => {
  const rest: Partial<ChannelStats> = { ...c };
  delete rest.avatar;
  delete rest.avatars;
  delete rest.pictureTriedAt;
  return rest;
};

// ---- the boards, as a connection sees them ----

type Field = {
  id: string;
  name: string;
  kind: FieldKind;
  required: boolean;
  options: { id: string; name: string }[];
};
type Msg = {
  id: string;
  stageId: string;
  stage: string;
  name: string;
  channel: string;
  subject: string;
  body: string;
  note: string;
};
type Board = {
  id: string;
  name: string;
  slug: string;
  teamId: string;
  path: string;
  url: string;
  // a lead database (Sales > Leads), else an outreach board
  database: boolean;
  stages: { id: string; name: string; day: number | null }[];
  fields: Field[];
  messages: Msg[];
};

async function salesTeam(acting: Acting) {
  const team = await prisma.team.findUnique({
    where: { slug: DEPT.sales },
    select: { id: true, slug: true, name: true },
  });
  if (!team) throw new ToolError("There is no Sales department.");
  if (!worksDepartment(acting, team.id)) throw new ToolError("You don't work in Sales, so this connection can't reach its boards.");
  return team;
}

async function salesBoards(acting: Acting, origin: string): Promise<Board[]> {
  const team = await salesTeam(acting);
  const spaces = await prisma.space.findMany({
    where: { teamId: team.id },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      kind: true,
      parentId: true,
      leadBank: true,
      stages: {
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          name: true,
          messages: {
            orderBy: { sortOrder: "asc" },
            select: {
              id: true,
              name: true,
              channel: true,
              subject: true,
              body: true,
              note: true,
            },
          },
        },
      },
      fields: {
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          name: true,
          kind: true,
          required: true,
          options: {
            orderBy: { sortOrder: "asc" },
            select: { id: true, name: true },
          },
        },
      },
    },
  });
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const above = (s: (typeof spaces)[number]) => {
    const out: (typeof spaces)[number][] = [];
    for (let p = s.parentId ? byId.get(s.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) out.unshift(p);
    return out;
  };
  return spaces
    .filter((s) => s.kind === "board")
    .map((s) => {
      const up = above(s);
      return {
        id: s.id,
        name: s.name,
        slug: s.slug,
        teamId: team.id,
        path: [...up.map((x) => x.name), s.name].join(" › "),
        url: `${origin}/org/${team.slug}/${up.map((x) => x.slug).join("/")}?board=${s.slug}`,
        database: up.some((x) => x.leadBank),
        stages: s.stages.map((st) => ({
          id: st.id,
          name: st.name,
          day: dayOf(st.name),
        })),
        fields: s.fields
          .filter((f) => isFieldKind(f.kind))
          .map((f) => ({
            id: f.id,
            name: f.name,
            kind: f.kind as FieldKind,
            required: f.required,
            options: f.options,
          })),
        messages: s.stages.flatMap((st) => st.messages.map((m) => ({ ...m, stageId: st.id, stage: st.name }))),
      };
    });
}

async function boardOf(acting: Acting, origin: string, key: string): Promise<Board> {
  const boards = await salesBoards(acting, origin);
  const b = boards.find((x) => x.id === key) ?? boards.find((x) => same(x.name, key));
  if (!b) throw new ToolError(`No Sales board called ${key}. The boards: ${boards.map((x) => `${x.name} (${x.id})`).join("; ")}.`);
  return b;
}

const fieldOf = (board: Board, key: string): Field => {
  const f = board.fields.find((x) => x.id === key) ?? board.fields.find((x) => same(x.name, key));
  if (!f) throw new ToolError(`${board.name} has no field called ${key}. Its fields: ${board.fields.map((x) => x.name).join(", ")}.`);
  return f;
};
const stageOf = (board: Board, key: string) => {
  const s = board.stages.find((x) => x.id === key) ?? board.stages.find((x) => same(x.name, key));
  if (!s) throw new ToolError(`${board.name} has no stage called ${key}. Its stages: ${board.stages.map((x) => x.name).join(", ")}.`);
  return s;
};
// where a new lead can start: before Ready to reach out, or Dead. It goes
// there once every message is approved and filled in (moveLead, the one
// guard every stage change here goes through).
const startIn = (board: Board, s: Board["stages"][number]) => {
  const start = outreachStart(board.stages);
  if (start >= 0 && board.stages.indexOf(s) >= start && !isDead(s.name)) throw new ToolError(`A new lead can't start in ${s.name}. Add it before ${board.stages[start].name}; it moves there once every message is filled in and approved.`);
  return s;
};
const messageOf = (board: Board, key: string) => {
  const m = board.messages.find((x) => x.id === key) ?? board.messages.find((x) => same(x.name, key)) ?? board.messages.find((x) => same(`${x.stage} · ${x.name}`, key));
  if (!m) throw new ToolError(`${board.name} has no message called ${key}. Its messages: ${board.messages.map((x) => `${x.name} (${x.id})`).join("; ")}.`);
  return m;
};

// who a lead can be given to: Level 1, and everyone who works in Sales
async function salesPeople(teamId: string) {
  return prisma.user.findMany({
    where: {
      employment: { not: "former" },
      OR: [{ role: "admin" }, { email: DEVELOPER }, { departments: { some: { id: teamId } } }],
    },
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
  });
}
async function personOf(teamId: string, key: string) {
  const people = await salesPeople(teamId);
  const p = people.find((x) => x.id === key) ?? people.find((x) => same(x.email, key)) ?? people.find((x) => same(x.name, key));
  if (!p) throw new ToolError(`Nobody in Sales called ${key}. The people: ${people.map((x) => x.name).join(", ")}.`);
  return p;
}

// ---- what comes in, in plain shapes ----

// one value, or several (a person with two phones, two Instagram pages)
const oneOrMore = (max: number) => z.union([z.string().max(max), z.array(z.string().max(max)).max(20)]);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const contactIn = z
  .object({
    id: z.string().max(64).optional().describe("Keep a person's id when changing them, so their marks stay theirs"),
    name: z.string().max(120).optional(),
    role: z.string().max(60).optional().describe("Host, Producer, Founder, Assistant…"),
    email: oneOrMore(300).optional().describe("One address, or several"),
    emails: z.array(z.string().max(300)).max(20).optional().describe("The same as email, as a list"),
    phone: oneOrMore(60).optional(),
    linkedin: oneOrMore(300).optional().describe("Their LinkedIn page"),
    instagram: oneOrMore(300).optional().describe("Their Instagram page or @handle"),
    youtube: oneOrMore(300).optional().describe("Their YouTube channel"),
    x: oneOrMore(300).optional(),
    facebook: oneOrMore(300).optional().describe("Their Facebook page"),
    website: oneOrMore(300).optional().describe("Any other page of theirs"),
    links: z.array(z.string().max(300)).max(30).optional().describe("Any of their links, handles, emails or numbers, each filed by what it is (Instagram, LinkedIn, Facebook, a website, an email, a phone)"),
  })
  .describe("A person on the lead");
type ContactIn = z.infer<typeof contactIn>;
const linkIn = z.union([z.string().max(500), z.object({ label: z.string().max(80).default(""), url: z.string().max(500) })]);
const draftIn = z.object({
  subject: z.string().max(300).default(""),
  body: z.string().min(1).max(20_000),
});
const openerIn = z.object({
  label: z.string().max(80).default("").describe('"Main · D1 Old hit still on top", "Backup · D2 View swing"'),
  drafts: z.record(z.string(), draftIn).describe("By message id or name (from list_boards), the wording written for this lead"),
  person: z.string().max(200).optional().describe("When these are one of the lead's people's own words (a co-host's): their name. They become that person's copies, not an opener"),
});

function toContact(raw: unknown, i: number): Contact {
  if (raw && typeof raw === "object" && "channels" in raw) return raw as Contact;
  const p = contactIn.safeParse(raw);
  if (!p.success) throw new ToolError(`Person ${i + 1}: ${z.prettifyError(p.error)}`);
  const d = p.data;
  const channels: Contact["channels"] = [];
  for (const e of [...new Set([...many(d.email), ...(d.emails ?? [])])]) if (e.trim()) channels.push({ kind: "email", value: e });
  const pages: [Exclude<keyof ContactIn, "id" | "name" | "role" | "email" | "emails">, Contact["channels"][number]["kind"]][] = [
    ["phone", "phone"],
    ["linkedin", "linkedin"],
    ["instagram", "instagram"],
    ["youtube", "youtube"],
    ["x", "x"],
    ["facebook", "other"],
    ["website", "other"],
  ];
  for (const [key, kind] of pages) for (const v of many(d[key])) if (v.trim()) channels.push({ kind, value: v });
  // any link at all, filed by what it is, once each
  for (const c of channelsIn((d.links ?? []).join("\n")).found) if (!channels.some((x) => x.kind === c.kind && x.value.toLowerCase() === c.value.toLowerCase())) channels.push(c);
  return {
    id: d.id ?? crypto.randomUUID(),
    name: d.name ?? "",
    role: d.role ?? "",
    channels,
  };
}

// people changed keep their ids (and so their marks and approvals): matched
// by id, else by name, else by an email address they share
function keepIds(before: Contact[], next: Contact[]): Contact[] {
  const emails = (c: Contact) => c.channels.filter((ch) => ch.kind === "email").map((ch) => ch.value.trim().toLowerCase());
  return next.map((c) => {
    if (before.some((b) => b.id === c.id)) return c;
    const match = before.find((b) => c.name.trim() && same(b.name, c.name)) ?? before.find((b) => emails(b).some((e) => emails(c).includes(e)));
    return match ? { ...c, id: match.id } : c;
  });
}

const toOpeners = (board: Board, raw: z.infer<typeof openerIn>[]): Opener[] =>
  raw.map((o) => ({
    label: o.label,
    drafts: Object.fromEntries(Object.entries(o.drafts).map(([k, d]) => [messageOf(board, k).id, { subject: d.subject, body: d.body }])),
    ...(o.person?.trim() ? { person: o.person.trim() } : {}),
  }));
// the lead's people, as stored
const peopleIn = (board: Board, values: Record<string, unknown>) => {
  const f = board.fields.find((x) => x.kind === "contacts");
  return f && Array.isArray(values[f.id]) ? (values[f.id] as Contact[]) : [];
};

// a field's value as the app stores it, from what Claude sends: tags by
// name (made on the spot through their Claude; a file import makes them only
// for someone who sets the app up), people and links
// in their plain shapes, then the app's own check (cleanValue)
async function storedValue(acting: Acting, board: Board, f: Field, raw: unknown, before: Contact[], added: string[]): Promise<unknown> {
  let v: unknown;
  switch (f.kind) {
    case "select":
    case "multi": {
      if (raw == null || raw === "") return null;
      // a multi field takes a list; a comma list in one string is split, so no tag is made of the whole line
      const names = (Array.isArray(raw) ? raw.map(String) : f.kind === "multi" && !f.options.some((o) => same(o.name, String(raw))) ? String(raw).split(",") : [String(raw)]).map((n) => n.trim()).filter(Boolean);
      if (f.kind === "select" && names.length > 1) throw new ToolError(`${f.name} takes one tag, not ${names.length}: ${names.join(", ")}.`);
      const ids: string[] = [];
      for (const n of names) {
        let o = f.options.find((x) => x.id === n) ?? f.options.find((x) => same(x.name, n));
        if (!o) {
          if (!setsUp(acting) && !viaClaude()) throw new ToolError(`${f.name} has no tag called ${n}. Its tags: ${f.options.map((x) => x.name).join(", ")}.`);
          const r = await addOption(f.id, n);
          if (r.error || !r.option) throw new ToolError(r.error ?? `The tag ${n} couldn't be added to ${f.name}.`);
          o = { id: r.option.id, name: r.option.name };
          f.options.push(o);
          added.push(`${f.name}: ${o.name}`);
        }
        ids.push(o.id);
      }
      v = ids;
      break;
    }
    case "count":
      v = raw == null || raw === "" ? null : typeof raw === "object" ? raw : { n: Number(raw), remark: "" };
      break;
    case "contacts":
      v = Array.isArray(raw) ? keepIds(before, raw.map(toContact)) : null;
      break;
    case "links":
      v = Array.isArray(raw) ? raw.map((l) => (typeof l === "string" ? { label: "", url: l } : l)) : null;
      break;
    case "checkbox":
      v = raw === true || raw === "yes" || raw === "true" ? true : null;
      break;
    default:
      v = raw == null ? null : String(raw);
  }
  const clean = cleanValue(
    f.kind,
    v,
    f.options.map((o) => o.id),
  );
  if ("error" in clean) throw new ToolError(`${f.name}: ${clean.error}`);
  return clean.value;
}

// ---- what goes out, readable ----

const LEAD_SELECT = {
  id: true,
  title: true,
  stageId: true,
  values: true,
  vars: true,
  notes: true,
  assignedTo: { select: { id: true, name: true } },
  createdAt: true,
  updatedAt: true,
  stageSince: true,
} satisfies Prisma.LeadSelect;
type LeadRow = Prisma.LeadGetPayload<{ select: typeof LEAD_SELECT }>;

function readable(f: Field, v: unknown): unknown {
  if (v == null) return null;
  switch (f.kind) {
    case "select":
      return (v as string[]).map((id) => f.options.find((o) => o.id === id)?.name ?? id)[0] ?? null;
    case "multi":
      return (v as string[]).map((id) => f.options.find((o) => o.id === id)?.name ?? id);
    case "contacts":
      // the same shape add_leads and update_lead take, so a person read can be sent back whole
      return (v as Contact[]).map((c) => {
        const by: Record<string, string[]> = {};
        for (const ch of c.channels) (by[ch.kind === "other" ? "website" : ch.kind] ??= []).push(ch.value);
        return { id: c.id, name: c.name, role: c.role || undefined, ...Object.fromEntries(Object.entries(by).map(([k, vs]) => [k, vs.length === 1 ? vs[0] : vs])) };
      });
    case "links":
      return (v as LinkValue[]).map((l) => ({ label: l.label, url: l.url }));
    case "count": {
      const c = v as { n: number | null; remark: string };
      return c.remark ? { n: c.n, remark: c.remark } : c.n;
    }
    default:
      return v;
  }
}

const brief = (board: Board, l: LeadRow) => {
  const values = (l.values ?? {}) as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const f of board.fields) if (values[f.id] != null) fields[f.name] = readable(f, values[f.id]);
  const stage = board.stages.find((s) => s.id === l.stageId);
  return {
    id: l.id,
    title: l.title,
    stage: stage ? { id: stage.id, name: stage.name } : null,
    since: l.stageSince.toISOString(),
    assigned_to: l.assignedTo?.name ?? null,
    fields,
    vars: (l.vars ?? {}) as Record<string, string>,
    url: `${board.url}&lead=${l.id}`,
    updated_at: l.updatedAt.toISOString(),
  };
};

// a lead's words to search: its name, its people, its field values

async function leadOf(acting: Acting, origin: string, id: string) {
  const row = await prisma.lead.findUnique({
    where: { id },
    select: { ...LEAD_SELECT, boardId: true, assignedToId: true, board: { select: { team: { select: { slug: true } } } } },
  });
  if (!row || !seesLead(acting, row)) throw new ToolError("That lead doesn't exist (or was deleted). Check its id with find_leads.");
  const board = await boardOf(acting, origin, row.boardId);
  return { row, board };
}

// ---- the tools ----

const schemaOf = (s: z.ZodType) => {
  const j = z.toJSONSchema(s, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  delete j.$schema;
  return j;
};

const leadIn = z.object({
  title: z.string().min(1).max(200).describe("The lead's name: the doctor or clinic, the podcast"),
  stage: z.string().optional().describe("A stage id or name before Ready to reach out, or Dead; the board's first stage when left out"),
  values: z.record(z.string(), z.unknown()).optional().describe("By field name or id: text as a string, a number as a number, tags as a name or a list of names, a checkbox as true"),
  contacts: z.array(contactIn).max(50).optional().describe("The people to write to"),
  links: z.array(linkIn).max(50).optional().describe("The lead's own pages: YouTube channel, a video, its Notion page, its website"),
  vars: z.record(z.string(), z.string().max(2000)).optional().describe("The words the templates fill in, by name: { Name, Guest, Gap… }"),
  notes: z.string().max(100_000).optional().describe("A write-up kept on the lead"),
  openers: z.array(openerIn).max(10).optional().describe("The emails written for this lead ahead, the main opener first, backups after"),
  assigned_to: z.string().optional().describe("Who it's given to: a person's id, name or email (from list_boards); else whoever's key this is"),
});

// imported: an import's add_leads (importActions importLeads), where a lead
// goes in without the properties the board requires, left empty, as a file
// can't always give them (Abhishek, 24 Oct 2026); a connection's calls still
// need them, and the schema never offers the choice
// contactLater: an import's leads whose pages are still being read, added
// without a contact as their contacts are filled in from those pages after
export function salesTools(acting: Acting, origin: string, { imported = false, contactLater }: { imported?: boolean; contactLater?: (title: string) => boolean } = {}): Tool[] {
  const tool = <S extends z.ZodType>(name: string, description: string, schema: S, run: (args: z.infer<S>) => Promise<unknown>): Tool => ({
    name,
    description,
    inputSchema: schemaOf(schema),
    run: async (args) => {
      const p = schema.safeParse(args);
      if (!p.success) throw new ToolError(`Check the arguments: ${z.prettifyError(p.error)}`);
      return run(p.data);
    },
  });

  return [
    tool("list_boards", "The Sales boards: each one's id, type (a lead database, where found leads are collected, or an outreach board), stages (in order, with how many leads on each), fields with their tags, message templates (id, stage, name, channel) and the people leads can be assigned to. Call this first.", z.object({}), async () => {
      const boards = await salesBoards(acting, origin);
      const [counts, people] = await Promise.all([
        prisma.lead.groupBy({
          by: ["stageId"],
          _count: { _all: true },
          where: { AND: [leadWhere(acting), { boardId: { in: boards.map((b) => b.id) } }] },
        }),
        boards.length ? salesPeople(boards[0].teamId) : [],
      ]);
      const on = new Map(counts.map((c) => [c.stageId, c._count._all]));
      return {
        boards: boards.map((b) => ({
          id: b.id,
          name: b.name,
          path: b.path,
          type: b.database ? "lead database" : "outreach",
          url: b.url,
          stages: b.stages.map((s) => ({
            id: s.id,
            name: s.name,
            day: s.day ?? undefined,
            leads: on.get(s.id) ?? 0,
          })),
          fields: b.fields.map((f) => ({
            id: f.id,
            name: f.name,
            kind: f.kind,
            required: f.required || undefined,
            tags: f.kind === "select" || f.kind === "multi" ? f.options.map((o) => o.name) : undefined,
          })),
          messages: b.messages.map((m) => ({
            id: m.id,
            stage: m.stage,
            name: m.name,
            channel: m.channel,
          })),
        })),
        people: people.map((p) => ({
          id: p.id,
          name: p.name,
          email: p.email,
        })),
        me: acting.name.replace(/ via Claude$/, ""),
      };
    }),

    tool("get_messages", "A board's message templates in full: each day's email, LinkedIn note or Instagram DM, with its subject, wording ({{Name}}-style variables filled per lead) and sending rule.", z.object({ board_id: z.string() }), async ({ board_id }) => {
      const b = await boardOf(acting, origin, board_id);
      return {
        board: b.name,
        messages: b.messages.map((m) => ({
          id: m.id,
          stage: m.stage,
          name: m.name,
          channel: m.channel,
          subject: m.subject || undefined,
          body: m.body,
          note: m.note || undefined,
        })),
      };
    }),

    tool(
      "find_leads",
      "Leads on a board, briefly: name, stage, who has it, its fields and people. Filter by stage, by who it's assigned to, or search anything (names, the podcast's name, emails, handles, a pasted link, field values; a typo still finds it). Pages of up to 200.",
      z.object({
        board_id: z.string().describe("The board's id or name"),
        stage: z.string().optional().describe("A stage id or name"),
        assigned_to: z.string().optional().describe("A person's id, name or email"),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      async (a) => {
        const board = await boardOf(acting, origin, a.board_id);
        const stage = a.stage ? stageOf(board, a.stage) : null;
        const person = a.assigned_to ? await personOf(board.teamId, a.assigned_to) : null;
        const rows = await prisma.lead.findMany({
          where: {
            AND: [leadWhere(acting)],
            boardId: board.id,
            ...(stage && { stageId: stage.id }),
            ...(person && { assignedToId: person.id }),
          },
          select: LEAD_SELECT,
        });
        const order = new Map(board.stages.map((s, i) => [s.id, i]));
        // the app's own search (lib/leadSearch): any name, the show's, a handle, a pasted link, a typo
        const hits = searchLeads(rows, (l) => haystack(leadTerms({ ...l, values: (l.values ?? {}) as Record<string, unknown>, vars: (l.vars ?? {}) as Record<string, unknown> }, board.fields)), a.search ?? "").sort((x, y) => (order.get(x.stageId) ?? 0) - (order.get(y.stageId) ?? 0) || x.updatedAt.getTime() - y.updatedAt.getTime());
        return {
          board: board.name,
          total: hits.length,
          offset: a.offset,
          leads: hits.slice(a.offset, a.offset + a.limit).map((l) => brief(board, l)),
        };
      },
    ),

    tool("get_lead", "Everything about one lead: its fields, people, links, variables, the emails written for it (openers and rewrites), what was sent, its channel's numbers, and its record of moves and hand-offs.", z.object({ lead_id: z.string() }), async ({ lead_id }) => {
      const { row, board } = await leadOf(acting, origin, lead_id);
      const [full, events, sent] = await Promise.all([
        prisma.lead.findUniqueOrThrow({
          where: { id: lead_id },
          select: {
            picks: true,
            marks: true,
            approvals: true,
            openers: true,
            drafts: true,
            channel: true,
            channelAt: true,
            assignedByName: true,
            assignedAt: true,
            editedByName: true,
            editedAt: true,
            createdBy: { select: { name: true } },
          },
        }),
        prisma.leadEvent.findMany({
          where: { leadId: lead_id },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: {
            kind: true,
            summary: true,
            reason: true,
            byName: true,
            createdAt: true,
          },
        }),
        prisma.sentMessage.findMany({
          where: { leadId: lead_id },
          orderBy: { sentAt: "desc" },
          select: {
            name: true,
            channel: true,
            subject: true,
            byName: true,
            sentAt: true,
          },
        }),
      ]);
      // a rewrite kept per opener ("msgId#1") is named with its opener, one for
      // one person on the lead ("msgId@c2") with them
      const values = (row.values ?? {}) as Record<string, unknown>;
      const people = board.fields.filter((f) => f.kind === "contacts").flatMap((f) => (Array.isArray(values[f.id]) ? (values[f.id] as Contact[]) : []));
      const nameOf = (key: string) => {
        const [base, person] = key.split("@");
        const [id, n] = base.split("#");
        const name = board.messages.find((m) => m.id === id)?.name ?? id;
        const who = person ? people.find((c) => c.id === person)?.name.trim() || "one of its people" : "";
        return `${name}${n ? ` (opener ${Number(n) + 1})` : ""}${who ? ` (for ${who})` : ""}`;
      };
      const openers = (Array.isArray(full.openers) ? (full.openers as Opener[]) : []).map((o) => ({
        label: o.label,
        drafts: Object.fromEntries(Object.entries(o.drafts).map(([k, d]) => [nameOf(k), d])),
      }));
      const drafts = Object.fromEntries(Object.entries((full.drafts ?? {}) as Record<string, unknown>).map(([k, d]) => [nameOf(k), d]));
      return {
        ...brief(board, row),
        board: board.name,
        notes: row.notes || undefined,
        added: `${row.createdAt.toISOString()} by ${full.createdBy.name}`,
        assigned_by: full.assignedByName ? `${full.assignedByName}, ${full.assignedAt?.toISOString() ?? ""}` : undefined,
        edited: full.editedByName ? `${full.editedByName}, ${full.editedAt?.toISOString() ?? ""}` : undefined,
        opener_in_use: ((full.picks ?? {}) as Record<string, string>).opener ?? "0",
        openers,
        rewritten: Object.keys(drafts).length ? drafts : undefined,
        approvals: full.approvals,
        marks: full.marks,
        channel: full.channel ? { ...withoutPictures(full.channel as unknown as ChannelStats), read_at: full.channelAt?.toISOString() } : undefined,
        sent: sent.map((s) => ({ ...s, sentAt: s.sentAt.toISOString() })),
        record: events.map((e) => ({
          what: e.summary,
          why: e.reason ?? undefined,
          by: e.byName,
          at: e.createdAt.toISOString(),
        })),
      };
    }),

    tool(
      "add_leads",
      "Put prepared leads on a board, up to 50 a call: a lead database (Leads › Podcast...) to collect them, or an outreach board, each with its fields, people (with their designation and links), its own links, notes, variables and opener emails. They land in the first stage (Dream list) unless a stage is given: one before Ready to reach out, or Dead, since a lead goes into Ready to reach out only once every message is filled in and approved. They go to whoever's key this is unless assigned_to says who. A lead whose name is already on the board is skipped, not doubled, unless allow_duplicates. Never added, whatever allow_duplicates says: a lead without a contact (a person with an email, phone number or handle), and a lead whose YouTube channel or Instagram page (its own, or a person's) is already on any Sales lead (anywhere in Leads or Outreach, Dead leads too). Every lead not added comes back in skipped with its reason, and for a duplicate, the lead already there (where, who added it and when, who has it, its link), or only that it's already registered to someone else when it isn't theirs to see. Always report the result to the person as a table, one row per lead: its name, Added or Not added, the reason, and for a duplicate the lead already there (its name, where it is, who added it, when, who has it, its link).",
      z.object({
        board_id: z.string().describe("The board's id or name"),
        leads: z.array(leadIn).min(1).max(50),
        stage: z.string().optional().describe("A stage id or name for all of them, before Ready to reach out, or Dead"),
        allow_duplicates: z.boolean().default(false),
      }),
      async (a) => {
        const board = await boardOf(acting, origin, a.board_id);
        const forAll = a.stage ? startIn(board, stageOf(board, a.stage)) : null;
        const existing = new Set(
          (
            await prisma.lead.findMany({
              where: { boardId: board.id },
              select: { title: true },
            })
          ).map((l) => l.title.trim().toLowerCase()),
        );
        const added: string[] = [];
        const created: { id: string; title: string; url: string }[] = [];
        const skipped: { title: string; reason: string; already?: { title: string; where: string; added_by: string; added_on: string; with?: string; url: string }[] }[] = [];
        const alreadyThere = (title: string, same: SameLead[]) => ({
          title,
          reason: `Already in Easeus HQ: ${sameLine(same[0])}.`,
          // someone else's says only that it's taken (lib/leadDupes hidden)
          already: same.filter((x) => !x.hidden).map((x) => ({
            title: x.title,
            where: `${x.where} (${x.stage})`,
            added_by: x.addedBy,
            added_on: new Date(x.addedOn).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
            with: x.assignedTo ?? undefined,
            url: `${origin}${x.href}`,
          })),
        });
        // the YouTube channels and Instagram pages added in this call so far, and which lead has each
        const channelsAdded = new Map<string, string>();
        const failed: { title: string; error: string }[] = [];
        for (const lead of a.leads) {
          const title = lead.title.trim().replace(/\s+/g, " ");
          if (!a.allow_duplicates && existing.has(title.toLowerCase())) {
            skipped.push({ title, reason: "already on the board" });
            continue;
          }
          try {
            // the first stage too: on a board that starts at Ready to reach out, nothing starts there
            const stage = lead.stage ? stageOf(board, lead.stage) : (forAll ?? board.stages[0]);
            if (!stage) throw new ToolError("This board has no stages yet.");
            startIn(board, stage);
            const values: Record<string, unknown> = {};
            const input: Record<string, unknown> = { ...(lead.values ?? {}) };
            if (lead.contacts) input[board.fields.find((f) => f.kind === "contacts")?.name ?? "Contacts"] = lead.contacts;
            if (lead.links) input[board.fields.find((f) => f.kind === "links")?.name ?? "Links"] = lead.links;
            for (const [key, raw] of Object.entries(input)) {
              const f = fieldOf(board, key);
              const v = await storedValue(acting, board, f, raw, [], added);
              if (v != null) values[f.id] = v;
            }
            // someone to reach, and a YouTube channel or Instagram page no Sales lead has yet (lib/leadDupes)
            if (!reachable(peopleIn(board, values)) && !contactLater?.(title)) {
              skipped.push({ title, reason: NEEDS_CONTACT });
              continue;
            }
            const channels = channelsOfValues(values);
            const twin = channels.find((c) => channelsAdded.has(c));
            if (twin) {
              skipped.push({ title, reason: `Its ${linkKind(twin)} is the same as "${channelsAdded.get(twin)}", added earlier in this call.` });
              continue;
            }
            const same = await sameChannel(channels, acting);
            if (same.length) {
              skipped.push(alreadyThere(title, same));
              continue;
            }
            const missing = board.fields.filter((f) => f.required && values[f.id] == null);
            if (missing.length && !imported) throw new ToolError(`${missing.map((f) => f.name).join(", ")} ${missing.length === 1 ? "is" : "are"} required on ${board.name}.`);
            // a co-host's own words become their copies (lib/space personOpeners)
            const split = personOpeners(lead.openers ? toOpeners(board, lead.openers) : [], peopleIn(board, values));
            const openers = split.openers;
            const vars = Object.fromEntries(
              Object.entries(lead.vars ?? {})
                .map(([k, v]) => [k.trim().slice(0, 60), v.trim().slice(0, 2000)])
                .filter(([k, v]) => k && v),
            );
            const to = lead.assigned_to ? await personOf(board.teamId, lead.assigned_to) : { id: acting.id, name: acting.name };
            // a file import's leads are its person's own (importActions); their Claude can give them to anyone in Sales
            if (to.id !== acting.id && !isFounder(acting) && !viaClaude()) throw new ToolError("A lead you add here is yours. Only Level 1 can give it to someone else.");
            const id = await prisma.$transaction(async (tx) => {
              // two adds at once with the same channel take turns, and the second is told (lib/leadDupes)
              if (channels.length) {
                await takeTurns(tx);
                const again = await sameChannel(channels, acting);
                if (again.length) throw new AlreadyThere(again);
              }
              if (!a.allow_duplicates) {
                // two imports at once (two tabs, two people) take turns on the board, so the
                // second sees what the first just added; the set above stays the fast path
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${board.id}::text))`;
                // not Prisma's mode "insensitive": that is ILIKE, where a "_" or "%" in a name matches anything
                const taken = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "Lead" WHERE "boardId" = ${board.id} AND lower(trim(title)) = lower(${title}) LIMIT 1`;
                if (taken.length) return null;
              }
              const made = await tx.lead.create({
                data: {
                  boardId: board.id,
                  stageId: stage.id,
                  title,
                  values: (await withTabTag(tx, board, values)) as Prisma.InputJsonValue,
                  vars,
                  notes: lead.notes ?? "",
                  openers: openers as unknown as Prisma.InputJsonValue,
                  ...(Object.keys(split.drafts).length ? { drafts: split.drafts as unknown as Prisma.InputJsonValue } : {}),
                  sortOrder: Date.now(),
                  createdById: acting.id,
                  assignedToId: to.id,
                  assignedByName: acting.name,
                  assignedAt: new Date(),
                },
                select: { id: true },
              });
              await tx.leadEvent.create({
                data: {
                  leadId: made.id,
                  kind: "created",
                  summary: `Created in ${stage.name}`,
                  toStage: stage.name,
                  byId: acting.id,
                  byName: acting.name,
                },
              });
              return made.id;
            });
            existing.add(title.toLowerCase());
            if (!id) {
              skipped.push({ title, reason: "already on the board" });
              continue;
            }
            created.push({ id, title, url: `${board.url}&lead=${id}` });
            for (const c of channels) channelsAdded.set(c, title);
          } catch (err) {
            if (err instanceof AlreadyThere) {
              skipped.push(alreadyThere(title, err.same));
              continue;
            }
            failed.push({
              title,
              error: err instanceof ToolError ? err.message : "It couldn't be saved.",
            });
            if (!(err instanceof ToolError)) console.error(err);
          }
        }
        return {
          board: board.name,
          created,
          skipped: skipped.length ? skipped : undefined,
          failed: failed.length ? failed : undefined,
          tags_added: added.length ? [...new Set(added)] : undefined,
        };
      },
    ),

    tool(
      "update_lead",
      "Change one lead: its name, any fields (by name), its people (the list given replaces the old one; keep ids to keep their marks), links, variables, write-up, who has it, its opener emails, a message rewritten for it alone, or its stage (with a reason when going back or skipping ahead).",
      z.object({
        lead_id: z.string(),
        title: z.string().min(1).max(200).optional(),
        values: z.record(z.string(), z.unknown()).optional().describe("By field name or id; null clears a field"),
        contacts: z.array(contactIn).max(50).optional(),
        links: z.array(linkIn).max(50).optional(),
        vars: z.record(z.string(), z.string().max(2000)).optional().describe("Empty text clears one"),
        notes: z.string().max(100_000).optional(),
        assigned_to: z.string().nullable().optional().describe("A person's id, name or email; null takes it off everyone"),
        openers: z.array(openerIn).max(10).optional().describe("Replaces the emails written for it ahead"),
        drafts: z.record(z.string(), draftIn.nullable()).optional().describe("By message id or name: wording for this lead alone; null puts the template back"),
        stage: z.string().optional().describe("A stage id or name"),
        reason: z.string().max(2000).optional().describe("Why, when moving back or skipping ahead"),
      }),
      async (a) => {
        const { row, board } = await leadOf(acting, origin, a.lead_id);
        const changed: string[] = [];
        const added: string[] = [];
        const check = (r: { error?: string }, what: string) => {
          if (r.error) throw new ToolError(`${what}: ${r.error}`);
          changed.push(what);
        };
        try {
          if (a.title !== undefined) check(await renameLead(row.id, a.title), "name");
          const values = (row.values ?? {}) as Record<string, unknown>;
          const input: Record<string, unknown> = { ...(a.values ?? {}) };
          if (a.contacts) input[board.fields.find((f) => f.kind === "contacts")?.name ?? "Contacts"] = a.contacts;
          if (a.links) input[board.fields.find((f) => f.kind === "links")?.name ?? "Links"] = a.links;
          for (const [key, raw] of Object.entries(input)) {
            const f = fieldOf(board, key);
            const before = f.kind === "contacts" && Array.isArray(values[f.id]) ? (values[f.id] as Contact[]) : [];
            const v = await storedValue(acting, board, f, raw, before, added);
            check(await setLeadValue(row.id, f.id, v), f.name);
          }
          for (const [k, v] of Object.entries(a.vars ?? {})) check(await setLeadVar(row.id, k, v), `{{${k}}}`);
          if (a.notes !== undefined) check(await setLeadNotes(row.id, a.notes), "write-up");
          if (a.openers) {
            // a co-host's own words become their copies, with the people as they are now (lib/space personOpeners)
            const now = await prisma.lead.findUniqueOrThrow({ where: { id: row.id }, select: { values: true, drafts: true } });
            const split = personOpeners(toOpeners(board, a.openers), peopleIn(board, (now.values ?? {}) as Record<string, unknown>));
            await prisma.lead.update({
              where: { id: row.id },
              data: {
                openers: split.openers as unknown as Prisma.InputJsonValue,
                ...(Object.keys(split.drafts).length ? { drafts: { ...((now.drafts ?? {}) as object), ...split.drafts } as unknown as Prisma.InputJsonValue } : {}),
                editedByName: acting.name,
                editedAt: new Date(),
              },
            });
            changed.push("openers");
          }
          for (const [k, d] of Object.entries(a.drafts ?? {})) {
            const m = messageOf(board, k);
            check(await setLeadDraft(row.id, m.id, d), d ? `${m.name} rewritten` : `${m.name} back to the template`);
          }
          if (a.stage) {
            const to = stageOf(board, a.stage);
            const r = await moveLead(row.id, to.id, Date.now(), a.reason);
            if (r.needsReason) throw new ToolError(`Moving to ${to.name} goes back or skips ahead, so it needs a reason: pass one.`);
            check(r, `moved to ${to.name}`);
          }
          // last: once it's someone else's, whoever gave it may no longer change it (lib/scope seesLead)
          if (a.assigned_to !== undefined) {
            const to = a.assigned_to ? await personOf(board.teamId, a.assigned_to) : null;
            check(await assignLead(row.id, to?.id ?? null), to ? `given to ${to.name}` : "unassigned");
          }
        } catch (err) {
          // whatever stopped it, what had landed by then is said too
          const why = err instanceof ToolError ? err.message : "It couldn't be saved.";
          if (!(err instanceof ToolError)) console.error(err);
          throw new ToolError(`${why}${changed.length ? ` (Already changed: ${changed.join(", ")}.)` : " Nothing was changed."}`);
        }
        return {
          lead: row.title,
          changed,
          tags_added: added.length ? added : undefined,
          url: `${board.url}&lead=${row.id}`,
        };
      },
    ),

    tool(
      "move_lead",
      "Move one lead to another stage. One step forward needs nothing; going back or skipping ahead needs a reason, which stays on the lead's record. Into Ready to reach out or any later stage (not Dead) only once every message is approved and filled in; otherwise it says what's left.",
      z.object({
        lead_id: z.string(),
        stage: z.string().describe("A stage id or name"),
        reason: z.string().max(2000).optional(),
      }),
      async (a) => {
        const { row, board } = await leadOf(acting, origin, a.lead_id);
        const to = stageOf(board, a.stage);
        const r = await moveLead(row.id, to.id, Date.now(), a.reason);
        if (r.needsReason) throw new ToolError(`Moving ${row.title} to ${to.name} goes back or skips ahead, so it needs a reason: pass one.`);
        if (r.error) throw new ToolError(r.error);
        return { lead: row.title, stage: to.name };
      },
    ),

    tool(
      "add_tag",
      "Add a tag to a tag field (Country, To check…) so leads can use it.",
      z.object({
        board_id: z.string(),
        field: z.string().describe("The field's name or id"),
        name: z.string().min(1).max(120),
      }),
      async (a) => {
        const board = await boardOf(acting, origin, a.board_id);
        const f = fieldOf(board, a.field);
        const r = await addOption(f.id, a.name);
        if (r.error || !r.option) throw new ToolError(r.error ?? "That tag couldn't be added.");
        return { field: f.name, tag: r.option.name, id: r.option.id };
      },
    ),
    tool(
      "update_templates",
      "Change a board's message templates, the wording every lead on it starts from: any message's name, channel, subject, wording ({{Name}}-style variables) or sending rule, or add a new message to a stage. Many in one call. A lead's own rewrite of a message stays its own, and what was sent keeps what went out.",
      z.object({
        board_id: z.string(),
        messages: z
          .array(
            z.object({
              message: z.string().optional().describe("The message's id or name, to change it; leave out to add a new one"),
              stage: z.string().optional().describe("For a new message: its stage's id or name"),
              name: z.string().max(120).optional(),
              channel: z.enum(["email", "instagram", "linkedin", "other"]).optional(),
              subject: z.string().max(300).optional(),
              body: z.string().max(20_000).optional(),
              note: z.string().max(500).optional().describe("When or whether to send it"),
            }),
          )
          .min(1)
          .max(50),
      }),
      async (a) => {
        const board = await boardOf(acting, origin, a.board_id);
        const done: string[] = [];
        try {
          for (const m of a.messages) {
            if (m.message) {
              const was = messageOf(board, m.message);
              const r = await updateMessage(was.id, { name: m.name, channel: m.channel, subject: m.subject, body: m.body, note: m.note });
              if (r.error) throw new ToolError(`${was.name}: ${r.error}`);
              done.push(`${was.name} changed`);
            } else {
              if (!m.stage) throw new ToolError("A new message needs its stage.");
              const st = stageOf(board, m.stage);
              const r = await createMessage(st.id, m.name ?? "", m.channel ?? "email", m.subject ?? "", m.body ?? "", m.note ?? "");
              if (r.error || !r.message) throw new ToolError(`A new message on ${st.name}: ${r.error ?? "it couldn't be added."}`);
              done.push(`${r.message.name} added to ${st.name} (${r.message.id})`);
            }
          }
        } catch (err) {
          const why = err instanceof ToolError ? err.message : "It couldn't be saved.";
          if (!(err instanceof ToolError)) console.error(err);
          throw new ToolError(`${why}${done.length ? ` (Already done: ${done.join(", ")}.)` : " Nothing was changed."}`);
        }
        return { board: board.name, done };
      },
    ),

    tool(
      "update_board",
      "Change a board itself: its name, its stages' names, new stages (after a given one, or last), the stages' order, its fields' names and whether each is required or shown on the cards, and its tags' names.",
      z.object({
        board_id: z.string(),
        name: z.string().max(120).optional().describe("The board's new name"),
        stages: z.array(z.object({ stage: z.string().describe("Its id or name"), name: z.string().max(120) })).max(50).optional().describe("Stages to rename"),
        add_stages: z.array(z.object({ name: z.string().max(120), after: z.string().optional().describe("The stage it follows (id or name); last if left out") })).max(20).optional(),
        stage_order: z.array(z.string()).max(100).optional().describe("Every stage, by id or name, in the new order"),
        fields: z.array(z.object({ field: z.string().describe("Its id or name"), name: z.string().max(120).optional(), required: z.boolean().optional(), on_card: z.boolean().optional() })).max(50).optional(),
        tags: z.array(z.object({ field: z.string(), tag: z.string().describe("The tag's id or name"), name: z.string().max(120) })).max(50).optional().describe("Tags to rename"),
      }),
      async (a) => {
        const board = await boardOf(acting, origin, a.board_id);
        const done: string[] = [];
        const check = (r: { error?: string }, what: string) => {
          if (r.error) throw new ToolError(`${what}: ${r.error}`);
          done.push(what);
        };
        try {
          if (a.name !== undefined) check(await renameSpace(board.id, a.name), `board renamed to ${a.name}`);
          for (const x of a.stages ?? []) {
            const st = stageOf(board, x.stage);
            check(await renameStage(st.id, x.name), `${st.name} renamed`);
          }
          for (const x of a.add_stages ?? []) {
            const r = await createStage(board.id, x.name, undefined, x.after ? stageOf(board, x.after).id : null);
            check(r, `${x.name} added${r.stage ? ` (${r.stage.id})` : ""}`);
          }
          if (a.stage_order) {
            // stages added in this same call are in the order where they were put
            const now = await prisma.boardStage.findMany({ where: { boardId: board.id }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
            const pick = (k: string) => now.find((x) => x.id === k) ?? now.find((x) => same(x.name, k));
            const ids = a.stage_order.map((k) => pick(k)?.id ?? k);
            check(await orderStages(board.id, ids), "stages put in order");
          }
          for (const x of a.fields ?? []) {
            const f = fieldOf(board, x.field);
            if (x.name !== undefined) check(await renameField(f.id, x.name), `${f.name} renamed`);
            if (x.required !== undefined || x.on_card !== undefined) check(await setFieldFlags(f.id, { required: x.required, onCard: x.on_card }), `${f.name} updated`);
          }
          for (const x of a.tags ?? []) {
            const f = fieldOf(board, x.field);
            const o = f.options.find((t) => t.id === x.tag) ?? f.options.find((t) => same(t.name, x.tag));
            if (!o) throw new ToolError(`${f.name} has no tag called ${x.tag}.`);
            check(await renameOption(o.id, x.name), `${o.name} renamed`);
          }
        } catch (err) {
          const why = err instanceof ToolError ? err.message : "It couldn't be saved.";
          if (!(err instanceof ToolError)) console.error(err);
          throw new ToolError(`${why}${done.length ? ` (Already done: ${done.join(", ")}.)` : " Nothing was changed."}`);
        }
        return { board: board.name, done };
      },
    ),

    tool(
      "delete",
      "Delete a lead, a message template, a stage, a tag or an empty board. Level 1 only. It goes to the board's bin with the reason, and can be put back from the app.",
      z.object({
        kind: z.enum(["lead", "message", "stage", "tag", "board"]),
        board_id: z.string().describe("The board it's on (for a board, the board itself)"),
        item: z.string().optional().describe("Its id or name: a lead's id; leave out for the board"),
        field: z.string().optional().describe("For a tag: the field it belongs to"),
        reason: z.string().min(1).max(2000),
      }),
      async (a) => {
        if (!isFounder(acting)) throw new ToolError("Only Level 1 can delete.");
        const board = await boardOf(acting, origin, a.board_id);
        const need = () => {
          if (!a.item) throw new ToolError(`Say which ${a.kind}.`);
          return a.item;
        };
        let what: string;
        let r: { error?: string };
        if (a.kind === "lead") {
          const { row, board: on } = await leadOf(acting, origin, need());
          if (on.id !== board.id) throw new ToolError(`${row.title} isn't on ${board.name}.`);
          [what, r] = [row.title, await deleteLead(row.id, a.reason)];
        } else if (a.kind === "message") {
          const m = messageOf(board, need());
          [what, r] = [m.name, await deleteMessage(m.id, a.reason)];
        } else if (a.kind === "stage") {
          const st = stageOf(board, need());
          [what, r] = [st.name, await deleteStage(st.id, a.reason)];
        } else if (a.kind === "tag") {
          if (!a.field) throw new ToolError("Say which field the tag is in.");
          const f = fieldOf(board, a.field);
          const o = f.options.find((t) => t.id === need()) ?? f.options.find((t) => same(t.name, need()));
          if (!o) throw new ToolError(`${f.name} has no tag called ${a.item}.`);
          [what, r] = [o.name, await deleteOption(o.id, a.reason)];
        } else {
          [what, r] = [board.name, await deleteSpace(board.id, a.reason)];
        }
        if (r.error) throw new ToolError(r.error);
        return { deleted: what, kind: a.kind, board: board.name };
      },
    ),
  ];
}
