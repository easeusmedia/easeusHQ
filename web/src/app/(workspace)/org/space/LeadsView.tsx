"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, Copy, Filter, Plus, Search, Table2, Trash2, Undo2, X } from "lucide-react";
import { ADDED, NO_FILTER, offerFor, offerNames, passesSheetFilter, REACH, hasReach, shownAs, type Offer, type OutreachBoard, type SheetData, type SheetFilter, type SheetLead } from "@/lib/leadSheet";
import { CONTACT_ROLES, hexOf, NEEDS_CONTACT, reachable, type Contact, type LinkValue, type OptionData } from "@/lib/space";
import type { SameLead } from "@/lib/leadDupes";
import type { MovedOn } from "./data";
import { contactTerms, haystack, linkTerms, parseQuery, searchLeads, type Haystack } from "@/lib/leadSearch";
import { AskAIButton, useAskAI } from "./AskAI";

// what a search finds each row by, worked out once per row as loaded
const hays = new WeakMap<SheetLead, Haystack>();
import { BoardTabs, SEG_ROW } from "./BoardTabs";
import { LeadSheet } from "./LeadSheet";
import { Approve, LeadTags, OfferPick, Paste, Person, SheetLeadWindow } from "./SheetLead";
import { CanBuild, Menu, SECTION, SECTION_BODY, SECTION_HEAD, SECTION_TITLE, hrefOf } from "./values";
import { chip } from "../../chip";
import { Avatar } from "../../TaskCard";
import { PlatformMark } from "../../PlatformIcon";
import { NewSpaceDialog } from "./NewSpaceDialog";
import { approveLead, createLead, deleteLeadForever, findRegistered, leadsWithChannel, setLeadDead } from "./actions";
import { ConfirmButton } from "../../ConfirmButton";
import { setParam } from "../../urlState";
import { closeOnBackdrop } from "../../dialog";

// Sales > Leads (Abhishek, 3 Nov 2026): one tab per market (Podcast,
// Doctors, any added later: lib/leadMarkets), each a spreadsheet anyone in
// Sales adds to. Approved, a lead goes to its board in outreach. A lead opens in its
// window (?lead=); one deleted goes to Dead leads, to restore or delete for good.
// Level 1 sees everyone's leads, by who added them and when; everyone else
// only their own, with a search that also says what's already registered
// (Abhishek, 1 Dec 2026).
export function LeadsView({
  teamId,
  portal,
  boards,
  counts,
  sheet,
  targets,
  canBuild,
  canAdd = canBuild,
  founder = false,
  moved = [],
  viewerId,
  initialLeadId,
}: {
  teamId: string;
  portal: { id: string; name: string };
  boards: { id: string; name: string; slug: string }[];
  // how many leads each tab has collected, by its id
  counts?: Record<string, number>;
  sheet: SheetData | null;
  // the outreach boards a lead can move to
  targets: OutreachBoard[];
  canBuild: boolean;
  // may add a tab (Sales' Level 2 too)
  canAdd?: boolean;
  // Level 1: everyone's leads
  founder?: boolean;
  // for Level 1's counts: this tab's leads since moved on to outreach
  moved?: MovedOn[];
  // whose page this is (Level 1's View as: theirs), for the checks on what's registered
  viewerId: string;
  initialLeadId: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [switching, startSwitch] = useTransition();
  const [openId, setOpenId] = useState<string | null>(initialLeadId);
  // a lead asked for that's in Dead leads (Open lead on a duplicate) shows there, found by its name
  const asked = initialLeadId ? sheet?.leads.find((l) => l.id === initialLeadId && l.dead) : undefined;
  const [query, setQuery] = useState(asked?.title ?? "");
  // nothing found: AI asked (AskAI)
  const askAI = useAskAI();
  // what's typed, looked for among every lead in Sales, theirs or not
  const registered = useRegistered(sheet?.id ?? null, founder ? "" : query.trim(), viewerId);
  const [dead, setDead] = useState(!!asked);
  // the Filter menu's picks (lib/leadSheet passesSheetFilter)
  const [filter, setFilter] = useState<SheetFilter>(NO_FILTER);
  // a restore or a delete that didn't go through
  const [failed, setFailed] = useState<string | null>(null);
  // leads on their way to outreach
  const [approving, setApproving] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  // the tab being switched to, until it arrives
  const [going, setGoing] = useState<string | null>(null);
  if (going && (sheet?.slug === going || !switching)) setGoing(null);

  function open(id: string | null) {
    setOpenId(id);
    setParam("lead", id);
  }
  // another tab: a step you can go Back to, staying where you are on the page
  function switchTo(slug: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("board", slug);
    url.searchParams.delete("lead");
    setOpenId(null);
    setQuery("");
    setDead(false);
    setFilter(NO_FILTER);
    setGoing(slug);
    startSwitch(() => router.push(`${url.pathname}${url.search}`, { scroll: false }));
  }

  if (!sheet) {
    return (
      <>
        <div className="fade-in flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-16 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-accent/15 text-accent">
            <Table2 size={18} />
          </span>
          <p className="text-sm font-medium">No tabs yet</p>
          {canAdd && (
            <button type="button" onClick={() => setCreating(true)} className="btn btn-sm btn-glow">
              <Plus size={14} /> New tab
            </button>
          )}
        </div>
        <NewSpaceDialog open={creating} onClose={() => setCreating(false)} teamId={teamId} parentId={portal.id} kind="board" base={pathname} siblings={[]} tab />
      </>
    );
  }

  const q = query.trim();
  const deadCount = sheet.leads.filter((l) => l.dead).length;
  // the tab's leads (or dead ones) the search finds (lib/leadSearch: name,
  // people, their handles, links, notes, tags), then the ones the filter keeps
  const tagName = (id: string) => sheet.tagsField?.options.find((o) => o.id === id)?.name ?? "";
  const tab = sheet.leads.filter((l) => l.dead === dead);
  const searched = searchLeads(tab, (l) => hays.get(l) ?? hays.set(l, haystack([l.title, l.notes, ...contactTerms(l.contacts), ...linkTerms(l.links), ...l.tags.map(tagName)])).get(l)!, q);
  // what AI picked for this search, once asked: those, best first
  const aiIds = askAI.idsFor(sheet.id, q);
  const found = aiIds ? aiIds.flatMap((id) => tab.find((l) => l.id === id) ?? []) : searched;
  const offerAI = !!q && (searched.length === 0 || aiIds !== null);
  const shown = found.filter((l) => passesSheetFilter(l, filter));
  // everything uploaded here, wherever it is now; searched or narrowed
  // down (or among the dead), only what's listed
  const narrowed = dead || !!q || filter.has.length > 0 || filter.tags.length > 0;
  const uploads: Upload[] = narrowed
    ? found.filter((l) => passesSheetFilter(l, { ...filter, added: null, by: [] })).map((l) => ({ by: l.createdBy, at: l.createdAt, gone: null }))
    : [...sheet.leads.map((l) => ({ by: l.createdBy, at: l.createdAt, gone: l.dead ? ("dead" as const) : null })), ...moved.map((m) => ({ ...m, gone: "outreach" as const }))];
  // already registered, beside what's listed here: someone else's, or their own elsewhere
  const taken = registered.found.filter((r) => r.hidden || !shown.some((l) => l.id === r.id));
  // what's picked, each to take off on its own
  const picked = [
    ...ADDED.filter((a) => a.key === filter.added).map((a) => ({ key: `added:${a.key}`, label: a.label, off: () => setFilter((f) => ({ ...f, added: null })) })),
    ...filter.by.map((id) => ({ key: `by:${id}`, label: `Added by ${sheet.leads.find((l) => l.createdBy.id === id)?.createdBy.name ?? "someone"}`, off: () => setFilter((f) => ({ ...f, by: f.by.filter((x) => x !== id) })) })),
    ...REACH.filter((r) => filter.has.includes(r.key)).map((r) => ({ key: `has:${r.key}`, label: `Has ${r.label === "Email" || r.label === "Phone" ? r.label.toLowerCase() : r.label}`, off: () => setFilter((f) => ({ ...f, has: f.has.filter((x) => x !== r.key) })) })),
    ...(sheet.tagsField?.options ?? []).filter((o) => filter.tags.includes(o.id)).map((o) => ({ key: `tag:${o.id}`, label: `Tag: ${o.name}`, off: () => setFilter((f) => ({ ...f, tags: f.tags.filter((x) => x !== o.id) })) })),
  ];
  const lead = openId ? (sheet.leads.find((l) => l.id === openId && !l.dead) ?? null) : null;
  async function act(work: Promise<{ error?: string }>) {
    setFailed(null);
    const res = await work.catch(() => ({ error: "That couldn't be saved. Check your connection and try again." }));
    if (res.error) setFailed(res.error);
    else router.refresh();
  }
  // round and quiet at the row's end, as the list's links are
  const ROUND = "grid size-8 place-items-center rounded-full bg-white/[0.04] text-muted ring-1 ring-white/[0.07] transition-colors hover:bg-white/[0.08]";
  async function approve(l: SheetLead, boardId: string) {
    setApproving((s) => new Set(s).add(l.id));
    await act(approveLead(l.id, boardId));
    setApproving((s) => new Set([...s].filter((x) => x !== l.id)));
  }
  const approveAction = (l: SheetLead) => (
    <Approve title={l.title} to={offerFor(l.tags, sheet.offers)} offers={sheet.offers} busy={approving.has(l.id)} className="btn btn-xs btn-ghost disabled:opacity-40" onApprove={(boardId) => approve(l, boardId)} />
  );
  const deadActions = (l: SheetLead) => (
    <>
      <button type="button" onClick={() => act(setLeadDead(l.id, false))} title="Restore" aria-label={`Restore ${l.title}`} className={`${ROUND} hover:text-foreground`}>
        <Undo2 size={14} />
      </button>
      <span title="Delete for good" className="flex">
        <ConfirmButton message={`Delete “${l.title}” for good? This can't be undone.`} onConfirm={() => act(deleteLeadForever(l.id))} className={`${ROUND} hover:text-red-400`}>
          <Trash2 size={14} />
          <span className="sr-only">Delete {l.title} for good</span>
        </ConfirmButton>
      </span>
    </>
  );
  const roles = [...new Set(sheet.leads.flatMap((l) => l.contacts.map((p) => p.role).filter(Boolean)))];

  return (
    // whoever builds renames and deletes the tags too (TagEditor)
    <CanBuild.Provider value={canBuild}>
    <div className="flex min-w-0 flex-col gap-4">
      <BoardTabs
        teamId={teamId}
        portalId={portal.id}
        boards={boards}
        counts={counts}
        active={going ?? sheet.slug}
        current={{ id: sheet.id, name: sheet.name }}
        loading={!!going}
        canBuild={canBuild}
        canAdd={canAdd}
        onSwitch={switchTo}
        templates={[]}
        deleteHint="It's kept with what was deleted. A tab still holding leads can't be deleted."
        tabs
      />

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-8 w-full items-center gap-2 rounded-full bg-white/[0.04] px-3 ring-1 ring-white/[0.07] transition-shadow focus-within:ring-accent/40 sm:w-72">
          <Search size={14} className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              } else if (e.key === "Enter" && offerAI && !aiIds) askAI.ask(sheet.id, q);
            }}
            placeholder="Search leads, people and links"
            aria-label="Search leads, people and links"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none! placeholder:text-muted/60"
          />
        </label>
        {offerAI && <AskAIButton on={aiIds !== null} busy={askAI.busy} error={askAI.errorFor(sheet.id, q)} onClick={() => askAI.ask(sheet.id, q)} />}
        {found.length > 0 || picked.length ? (
          <Menu
            height={440}
            width={340}
            buttonClassName={chip(picked.length > 0)}
            button={
              <>
                <Filter size={13} className="text-accent" /> {picked.length ? `${picked.length} ${picked.length === 1 ? "filter" : "filters"}` : "Filter"}
              </>
            }
          >
            {() => <LeadsFilter leads={found} tags={sheet.tagsField?.options ?? []} people={founder} filter={filter} onChange={setFilter} />}
          </Menu>
        ) : null}
        {picked.map((p) => (
          <span key={p.key} className={`fade-in ${chip(true)} pr-1.5`}>
            <span className="min-w-0 truncate">{p.label}</span>
            <button type="button" onClick={p.off} aria-label={`Remove ${p.label}`} title="Remove" className="grid size-5 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-white/[0.08] hover:text-foreground">
              <X size={11} />
            </button>
          </span>
        ))}
        {/* the tab's leads, or the ones deleted */}
        {(deadCount > 0 || dead) && (
          <div className={SEG_ROW}>
            {(
              [
                [false, "Leads", sheet.leads.length - deadCount],
                [true, "Dead leads", deadCount],
              ] as const
            ).map(([key, label, n]) => (
              <button key={label} type="button" aria-pressed={dead === key} onClick={() => setDead(key)} className="seg rounded-full px-3 py-1 text-xs font-medium">
                {label}
                {/* the count, quietly beside it */}
                <span className="ml-1.5 text-[11px] font-normal text-muted tabular-nums">{n}</span>
              </button>
            ))}
          </div>
        )}
        <AddLead boardId={sheet.id} roles={roles} tagsField={sheet.tagsField} offers={sheet.offers} viewerId={viewerId} onAdded={() => setDead(false)} />
      </div>
      {founder && <AddedBy uploads={uploads} filter={filter} onChange={setFilter} />}
      <Registered found={taken} error={registered.error} />
      {failed && (
        <p role="alert" className="fade-in text-xs text-red-300">
          {failed}
        </p>
      )}

      <div className={`min-w-0 transition-opacity duration-200 ${switching ? "opacity-50" : ""}`}>
        {/* nothing is said to be missing until every lead in Sales has been looked through */}
        {!shown.length && (registered.checking || registered.error || taken.length > 0) ? null : shown.length ? (
          dead ? (
            <LeadSheet key="dead" tab={sheet.id} leads={shown} tagsField={sheet.tagsField} filterKey={JSON.stringify([sheet.id, q, "dead"])} actions={deadActions} />
          ) : (
            <LeadSheet key="leads" tab={sheet.id} leads={shown} tagsField={sheet.tagsField} filterKey={JSON.stringify([sheet.id, q])} onOpen={(l) => open(l.id)} actions={sheet.offers.length ? approveAction : undefined} />
          )
        ) : (
          <p className="fade-in rounded-2xl border border-dashed border-border px-5 py-12 text-center text-sm text-muted">{picked.length ? "No leads match these filters." : q ? "No leads match this search." : dead ? "No dead leads." : "No leads yet."}</p>
        )}
      </div>

      <SheetLeadWindow lead={lead} sheet={sheet} targets={targets} roles={roles} onClose={() => open(null)} />
    </div>
    </CanBuild.Provider>
  );
}

// Leadwell's Filter menu (Abhishek, 20 Nov 2026), in the look of the
// outreach boards' own: when it was added, who added it, and what it can be
// reached on, each a row of chips with how many leads have it
// (people: Level 1's, who added each)
function LeadsFilter({ leads, tags, people: byPeople, filter, onChange }: { leads: SheetLead[]; tags: OptionData[]; people: boolean; filter: SheetFilter; onChange: (f: SheetFilter) => void }) {
  // the menu's moment: it's drawn afresh each time it opens
  const [now] = useState(() => Date.now());
  const people = [...Map.groupBy(leads, (l) => l.createdBy.id).values()].map((ls) => ({ ...ls[0].createdBy, count: ls.length })).sort((a, b) => b.count - a.count);
  const any = filter.added || filter.by.length || filter.has.length || filter.tags.length;
  // only the tags some lead here has (or one ticked)
  const tagCounts = tags.map((o) => ({ ...o, count: leads.filter((l) => l.tags.includes(o.id)).length })).filter((o) => o.count || filter.tags.includes(o.id));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <div className="flex max-h-[min(26rem,70vh)] flex-col overflow-y-auto p-1.5">
      <Group label="Added">
        {ADDED.map((a) => (
          <Pick key={a.key} on={filter.added === a.key} count={leads.filter((l) => now - Date.parse(l.createdAt) <= a.ms).length} onClick={() => onChange({ ...filter, added: filter.added === a.key ? null : a.key })}>
            {a.label}
          </Pick>
        ))}
      </Group>
      {byPeople && people.length > 1 && (
        <Group label="Added by">
          {people.map((p) => (
            <Pick key={p.id} on={filter.by.includes(p.id)} count={p.count} onClick={() => onChange({ ...filter, by: toggle(filter.by, p.id) })}>
              <Avatar name={p.name} size={16} presence={false} />
              {p.name}
            </Pick>
          ))}
        </Group>
      )}
      {tagCounts.length > 0 && (
        <Group label="Tags">
          {tagCounts.map((o) => (
            <Pick key={o.id} on={filter.tags.includes(o.id)} count={o.count} onClick={() => onChange({ ...filter, tags: toggle(filter.tags, o.id) })}>
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: hexOf(o.color) }} />
              {o.name}
            </Pick>
          ))}
        </Group>
      )}
      <Group label="Has">
        {REACH.map((r) => (
          <Pick key={r.key} on={filter.has.includes(r.key)} count={leads.filter((l) => hasReach(l, r.key)).length} onClick={() => onChange({ ...filter, has: toggle(filter.has, r.key) })}>
            {r.label}
          </Pick>
        ))}
      </Group>
      {any ? (
        <div className="fade-in mt-1 flex justify-end border-t border-white/[0.06] px-1.5 pt-2 pb-0.5">
          <button type="button" onClick={() => onChange(NO_FILTER)} className="btn btn-xs btn-ghost">
            Clear all
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Level 1's two filters, always in view (Abhishek, 1 Dec 2026): whose leads,
// each with how many they've uploaded, and the last 24 hours, which the
// counts then go by. The same picks as the Filter menu's. Everything uploaded
// counts, and what's no longer on the list is said beside it.
type Upload = { by: { id: string; name: string }; at: string; gone: "outreach" | "dead" | null };
function AddedBy({ uploads, filter, onChange }: { uploads: Upload[]; filter: SheetFilter; onChange: (f: SheetFilter) => void }) {
  const now = useNow();
  const day = ADDED[0];
  const within = (ms: number) => uploads.filter((u) => now - Date.parse(u.at) <= ms);
  const since = ADDED.find((a) => a.key === filter.added);
  const counted = since ? within(since.ms) : uploads;
  const theirs = (list: Upload[]) => (filter.by.length ? list.filter((u) => filter.by.includes(u.by.id)) : list);
  // everyone who has added one, in the same order whatever is picked
  const people = [...new Map(uploads.map((u) => [u.by.id, u.by])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const gone = (to: Upload["gone"]) => theirs(counted).filter((u) => u.gone === to).length;
  const away = [gone("outreach") && `${gone("outreach")} moved to outreach`, gone("dead") && `${gone("dead")} in Dead leads`].filter(Boolean).join(", ");
  if (!people.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className={SEG_ROW}>
        {[null, ...people].map((p) => (
          <button
            key={p?.id ?? "all"}
            type="button"
            aria-pressed={p ? filter.by.length === 1 && filter.by[0] === p.id : !filter.by.length}
            onClick={() => onChange({ ...filter, by: p ? [p.id] : [] })}
            className="seg flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
          >
            {p && <Avatar name={p.name} size={16} presence={false} />}
            {p?.name ?? "Everyone"}
            <span className="text-[11px] font-normal text-muted tabular-nums">{(p ? counted.filter((u) => u.by.id === p.id) : counted).length}</span>
          </button>
        ))}
      </div>
      <button type="button" aria-pressed={filter.added === day.key} onClick={() => onChange({ ...filter, added: filter.added === day.key ? null : day.key })} className={chip(filter.added === day.key)}>
        {day.label}
        <span className="text-[11px] text-muted tabular-nums">{theirs(within(day.ms)).length}</span>
      </button>
      {away && <span className="text-xs text-muted tabular-nums">{away}</span>}
    </div>
  );
}
// now, moving on each minute, so "last 24 hours" stays true on a page left open
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

// What's typed, looked for among every lead in Sales a moment after the
// typing stops (actions findRegistered). Until it answers, nothing here says
// a lead isn't there; if it can't, it says so.
type Checked = { key: string; found: SameLead[]; error: string | null };
function useRegistered(boardId: string | null, query: string, viewerId: string): { found: SameLead[]; checking: boolean; error: string | null } {
  const [checked, setChecked] = useState<Checked | null>(null);
  const worth = !!boardId && (parseQuery(query)?.compact.length ?? 0) >= 3;
  const key = `${boardId}:${query}`;
  useEffect(() => {
    if (!worth) return;
    let live = true;
    const t = setTimeout(async () => {
      const res: Awaited<ReturnType<typeof findRegistered>> = await findRegistered(boardId!, query, viewerId).catch(() => ({ error: "Couldn't check whether this lead is already registered. Check your connection and search again." }));
      if (live) setChecked({ key, found: res.found ?? [], error: res.error ?? null });
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [worth, boardId, query, key, viewerId]);
  if (!worth) return { found: [], checking: false, error: null };
  return checked?.key === key ? { found: checked.found, checking: false, error: checked.error } : { found: [], checking: true, error: null };
}

function Registered({ found, error }: { found: SameLead[]; error: string | null }) {
  if (error)
    return (
      <p role="alert" className="fade-in text-xs text-red-300">
        {error}
      </p>
    );
  if (!found.length) return null;
  return (
    <section role="status" className="fade-in rounded-2xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3">
      <SameLeads leads={found} />
    </section>
  );
}

// Leads already there, each as much as they may know of it: their own with
// where it is and a way to open it, someone else's only that it's taken
function SameLeads({ leads }: { leads: SameLead[] }) {
  return (
    <ul className="flex max-h-60 flex-col gap-3 overflow-y-auto">
      {leads.map((l, i) => (
        <li key={l.id || `${l.title}:${i}`} className="flex min-w-0 items-start justify-between gap-3 max-sm:flex-col max-sm:gap-2">
          <div className="min-w-0">
            <p className="text-sm break-words text-foreground">{l.title}</p>
            {/* Level 1, and on the shared boards: whose it is, below */}
            {(l.hidden || l.mine) && <p className="text-xs text-amber-200/90">{l.hidden ? "Already registered to someone else" : "You've already added this lead"}</p>}
            {!l.hidden && (
              <>
                <p className="text-xs text-muted">
                  {l.where} · {l.stage}
                </p>
                <p className="text-xs text-muted">
                  Added by {l.addedBy} on {new Date(l.addedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}
                  {l.assignedTo && ` · With ${l.assignedTo}`}
                </p>
              </>
            )}
          </div>
          {/* in a new tab, so what's typed here stays as it is */}
          {!l.hidden && (
            <a href={l.href} target="_blank" rel="noopener noreferrer" className="btn btn-xs btn-ghost shrink-0">
              Open lead
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2 px-1.5 pt-1.5 pb-3">
      <p className="text-[11px] font-medium tracking-wide text-muted uppercase">{label}</p>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}
function Pick({ on, count, onClick, children }: { on: boolean; count: number; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={!count && !on}
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors duration-150 disabled:opacity-40 ${
        on ? "border-accent/50 bg-accent/15 text-foreground" : "border-white/[0.09] bg-white/[0.03] text-foreground/85 enabled:hover:border-white/20 enabled:hover:bg-white/[0.06]"
      }`}
    >
      {on && <Check size={11} strokeWidth={3} className="pop-in text-accent" />}
      {children}
      <span className={`tabular-nums ${on ? "text-accent" : "text-muted"}`}>{count}</span>
    </button>
  );
}

// Add lead (Abhishek, 3 Nov 2026): everything at once, its name, its people
// (each with a designation and the links, emails and numbers pasted for
// them), its own links and notes. A lead needs a name and at least one way
// to reach it. Added from Dead leads, it shows the leads, where it went.
const blankPerson = (): Contact => ({ id: crypto.randomUUID(), name: "", role: "", channels: [] });
// offers: its market's outreach boards, one of which it's for (lib/leadMarkets)
function AddLead({ boardId, roles, tagsField, offers, viewerId, onAdded }: { boardId: string; roles: string[]; tagsField: SheetData["tagsField"]; offers: Offer[]; viewerId: string; onAdded: () => void }) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState<Contact[]>([]);
  const [links, setLinks] = useState<LinkValue[]>([]);
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [offer, setOffer] = useState<string | null>(null);
  // the person it opens with: typing starts in the lead's own name, not theirs
  const [firstId, setFirstId] = useState("");
  // the form drawn afresh each time it opens (the paste boxes empty too)
  const [opens, setOpens] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a lead already holding its YouTube channel or Instagram page (lib/leadDupes): named, and it can't be added
  const [same, setSame] = useState<SameLead[]>([]);
  const tubes = JSON.stringify({
    urls: links.map((l) => l.url).filter((u) => /youtube\.com|instagram\.com/i.test(u)),
    people: people.flatMap((p) => p.channels.filter((c) => (c.kind === "youtube" || c.kind === "instagram") && c.value.trim())),
  });
  useEffect(() => {
    const { urls, people: theirs } = JSON.parse(tubes) as { urls: string[]; people: Contact["channels"] };
    const none = !urls.length && !theirs.length;
    let live = true;
    // checked as soon as a channel is in, a moment after the typing stops
    const t = setTimeout(
      async () => {
        const res = none ? { same: [] } : await leadsWithChannel(boardId, urls.map((url) => ({ url })), [{ id: "p", name: "", role: "", channels: theirs }], viewerId).catch(() => ({ same: [] }));
        if (live) setSame(res.same);
      },
      none ? 0 : 300,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [tubes, boardId, viewerId]);
  const allRoles = [...new Set([...CONTACT_ROLES, "CTO", ...roles, ...people.map((p) => p.role).filter(Boolean)])];
  // with more than one board, which it's for
  const needsOffer = `Choose ${offerNames(offers)}.`;

  // what's typed stays until Cancel, the close button, a click outside or
  // the lead being added (Abhishek, 28 Nov 2026: a warning or a look at the
  // lead already there must never mean filling it all in again)
  const started = !!title.trim() || links.length > 0 || !!notes.trim() || tags.length > 0 || !!offer || people.some((p) => p.name.trim() || p.role.trim() || p.channels.length);
  function clear() {
    const first = blankPerson();
    setTitle("");
    setFirstId(first.id);
    setPeople([first]);
    setLinks([]);
    setNotes("");
    setTags([]);
    setOffer(null);
    setError(null);
    setSame([]);
    setOpens((n) => n + 1);
  }
  function open() {
    if (!started) clear();
    ref.current?.showModal();
  }
  function cancel() {
    clear();
    ref.current?.close();
  }
  async function submit(form: HTMLFormElement) {
    const kept = people.filter((p) => p.name.trim() || p.role.trim() || p.channels.some((c) => c.value.trim()));
    if (!title.trim()) return setError("Give the lead a name.");
    if (offers.length > 1 && !offer) return setError(needsOffer);
    // nothing left behind in a paste box (an email in the lead's links, say)
    if ([...form.querySelectorAll<HTMLInputElement>("input[data-paste]")].some((i) => i.value.trim())) return setError("Add or clear the pasted text first.");
    if (!reachable(kept)) return setError(NEEDS_CONTACT);
    if (same.length) return setError("This lead is already in Easeus HQ.");
    setBusy(true);
    setError(null);
    const res = await createLead(boardId, title, links, { contacts: kept.map((p) => ({ ...p, name: p.name.trim() })), notes, tags, offer: offer ?? undefined }).catch(() => ({ error: "That couldn't be saved. Check your connection and try again.", id: undefined }));
    setBusy(false);
    if ("same" in res && res.same?.length) setSame(res.same);
    if (res.error || !res.id) return setError(res.error ?? "That couldn't be saved.");
    cancel();
    onAdded();
    router.refresh();
  }
  const patch = (pid: string, change: (p: Contact) => Contact) => setPeople((ps) => ps.map((p) => (p.id === pid ? change(p) : p)));

  return (
    <>
      <button type="button" onClick={open} className="btn btn-sm btn-glow ml-auto">
        <Plus size={14} /> Add lead
      </button>
      <dialog
        ref={ref}
        onMouseDown={closeOnBackdrop.onMouseDown}
        onClick={(e) => {
          // only when this click closed it
          const was = e.currentTarget.open;
          closeOnBackdrop.onClick(e);
          if (was && !e.currentTarget.open) clear();
        }}
        className="dialog-grow glass fixed top-1/2 left-1/2 m-0 max-h-[88vh] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl p-0 text-foreground">
        <form
          key={opens}
          onSubmit={(e) => {
            e.preventDefault();
            submit(e.currentTarget);
          }}
          className="flex max-h-[88vh] flex-col"
        >
          <div className="flex shrink-0 items-center justify-between px-5 pt-4">
            <p className="text-xs font-medium text-muted">New lead</p>
            <button type="button" onClick={cancel} aria-label="Close" className="-mr-1.5 flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
              <X size={15} />
            </button>
          </div>
          <div className="shrink-0 px-5 pt-2 pb-4">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name" aria-label="Name" autoFocus className="w-full bg-transparent text-lg font-medium text-foreground outline-none! placeholder:text-muted/60" />
            {/* its tags, right under its name (a tab's own tag comes on its own) */}
            {offers.length > 1 && (
              <div className="mt-3">
                <OfferPick offers={offers} value={offer} onChange={setOffer} />
              </div>
            )}
            {tagsField && (
              <div className="mt-2">
                {/* its board is picked above, not again here */}
                <LeadTags field={{ ...tagsField, options: tagsField.options.filter((t) => !offers.some((o) => o.tag === t.id)) }} value={tags} save={setTags} />
              </div>
            )}
          </div>

          {same.length > 0 && (
            <section role="alert" className="fade-in mx-5 mb-4 shrink-0 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3">
              <p className="flex items-center gap-2 text-sm text-foreground">
                <Copy size={14} className="shrink-0 text-amber-300" />
                This lead is already in Easeus HQ
              </p>
              <div className="mt-2">
                <SameLeads leads={same} />
              </div>
            </section>
          )}
          <div className="flex min-h-0 flex-auto flex-col gap-3 overflow-y-auto px-5 pb-5">
            <section className={SECTION}>
              <div className={SECTION_HEAD}>
                <span className={SECTION_TITLE}>People</span>
                <button type="button" onClick={() => setPeople((ps) => [...ps, blankPerson()])} className="ml-auto flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-white/[0.05] hover:text-foreground">
                  <Plus size={13} /> Add person
                </button>
              </div>
              {people.length > 0 && (
                <div className={`${SECTION_BODY} flex flex-col gap-2.5`}>
                  {people.map((p) => (
                    <Person key={p.id} person={p} roles={allRoles} focus={p.id !== firstId} onChange={(change) => patch(p.id, change)} onBlur={() => {}} onRemove={() => setPeople((ps) => ps.filter((x) => x.id !== p.id))} />
                  ))}
                </div>
              )}
            </section>

            <section className={SECTION}>
              <div className={SECTION_HEAD}>
                <span className={SECTION_TITLE}>Links</span>
              </div>
              <div className={`${SECTION_BODY} flex flex-col gap-1.5`}>
                {links.map((l, i) => (
                  <div key={`${l.url}:${i}`} className="flex min-w-0 items-center gap-2 text-sm">
                    <PlatformMark url={l.url} size={13} className="text-muted" />
                    <span className="min-w-0 flex-1 truncate text-foreground/90">{shownAs({ kind: "other", value: l.url })}</span>
                    <button type="button" onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))} aria-label="Remove this link" title="Remove" className="grid size-6 shrink-0 place-items-center rounded-md text-muted transition-colors hover:text-rose-300">
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <Paste
                  placeholder="Paste a link"
                  onAdd={(found) => {
                    // emails and numbers belong to a person: left in the box
                    const urls = found.flatMap((c) => (c.kind === "email" || c.kind === "phone" ? [] : [hrefOf(c.kind, c.value) ?? c.value]));
                    setLinks((ls) => [...ls, ...urls.filter((u) => !ls.some((l) => l.url.toLowerCase() === u.toLowerCase())).map((url) => ({ label: "", url }))]);
                    return found.filter((c) => c.kind === "email" || c.kind === "phone").map((c) => c.value);
                  }}
                />
              </div>
            </section>

            <section className={SECTION}>
              <div className={SECTION_HEAD}>
                <span className={SECTION_TITLE}>Notes</span>
              </div>
              <div className={SECTION_BODY}>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  aria-label="Notes"
                  className="field-sizing-content max-h-72 min-h-20 w-full resize-none rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-sm leading-relaxed text-foreground outline-none! transition-colors focus:border-accent/40"
                />
              </div>
            </section>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-5 py-3">
            <p role="alert" className="min-w-0 truncate text-xs text-red-300">
              {/* the contact warning goes once a contact is in */}
              {(error === NEEDS_CONTACT && reachable(people)) || (error === needsOffer && offer) ? null : error}
            </p>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={cancel} className="btn btn-ghost">
                Cancel
              </button>
              <button disabled={busy || same.length > 0} className="btn btn-glow transition-opacity disabled:pointer-events-none disabled:opacity-35">
                {busy ? "Adding…" : "Add lead"}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </>
  );
}
