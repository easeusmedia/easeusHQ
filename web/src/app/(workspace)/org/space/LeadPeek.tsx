"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, Check, ChevronRight, Maximize2, Minimize2, Plus, Trash2, User } from "lucide-react";
import { assignLead, deleteLead, getLeadDetails, moveLead, moveLeadTo, renameField, renameLead, setFieldFlags, setLeadValue } from "./actions";
import type { OutreachBoard } from "@/lib/leadSheet";
import { StagePill } from "./pills";
import { ReasonDialog } from "./ReasonDialog";
import { ReplyDialog } from "./ReplyDialog";
import { Warning } from "./Warning";
import { LeadHistory } from "./LeadHistory";
import { Messages } from "./Messages";
import { LeadProfile } from "./LeadFacts";
import { openLeadChannel } from "./leadChannel";
import type { ChannelStats } from "@/lib/channelStats";
import { CanBuild, Menu, dateOf } from "./values";
import { EditableName } from "../../EditableName";
import { formatDateTime } from "../../TaskCard";
import { Dropdown } from "../../Dropdown";
import { chip } from "../../chip";
import { closeOnBackdrop } from "../../dialog";
import { approvalsMissing, asksWhoReplied, dayOf, needsApprovals, podcastName, togglePagePin, unapprovedLines, leadPeople, leadVars, moveNeedsReason, outreachStart, toneOf, unapprovedText, type BoardData, type Contact, type FieldData, type LeadData, type LeadEventData, type MarkChange, type Person, type Prepared, type SentData, type StageData, type Unapproved } from "@/lib/space";

// a lead moved into a stage goes to the end of it
const lastInStage = () => Date.now();

type Status = "saving" | "saved" | { error: string } | null;

// A lead's window, built like a task's (TaskDetailsDialog): the name and a
// History switch on top; its stage and assignee as chips;
// then everything known about it (details, from Day 1 its opens and replies,
// contacts), and last its messages, day by day; along the bottom, delete,
// who added it, and Close. History slides open beside it. Open while `lead`
// is set; closing calls onClose. Every change saves as it's made.
// canAssign: may give it to someone else (its person's own lead: only Level 1).
export function LeadPeek({ lead, board, people, canAssign = true, targets = [], onClose, onTrack }: { lead: LeadData | null; board: BoardData; people: Person[]; canAssign?: boolean; canBuild: boolean; targets?: OutreachBoard[]; onClose: () => void; onTrack: (id: string, change: MarkChange) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // the last lead stays drawn while the window fades out
  const [shown, setShown] = useState(lead);
  if (lead && lead !== shown) setShown(lead);
  const open = !!lead;
  // each opening draws the page afresh, so its editors start from the latest values
  const [opens, setOpens] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const [history, setHistory] = useState(false);
  // the whole window (Abhishek, 17 Oct 2026: a lead opens completely), for
  // reading and copying messages; stays so from one lead to the next until
  // switched back
  const [full, setFull] = useState(true);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpens((n) => n + 1);
      setHistory(false);
    }
  }

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      {...closeOnBackdrop}
      // only its own closing: a reason prompt inside it closing reaches here too
      onClose={(e) => e.target === e.currentTarget && open && onClose()}
      // the width eases open with the History panel, as a task's does, and
      // out to the whole window in full screen
      className={`dialog-grow glass fixed top-1/2 left-1/2 m-0 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl p-5 text-foreground max-sm:p-4 ${
        full ? "max-h-[calc(100dvh-2rem)] min-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-none" : `max-h-[88vh] min-h-0 max-w-[94vw] ${history ? "w-[63rem]" : "w-[41rem]"}`
      }`}
    >
      {shown && (
        <LeadPage key={`${shown.id}:${opens}`} lead={shown} open={open} board={board} people={people} canAssign={canAssign} targets={targets} history={history} onHistory={() => setHistory((h) => !h)} full={full} onFull={() => setFull((f) => !f)} close={() => ref.current?.close()} onDeleted={onClose} onTrack={onTrack} />
      )}
    </dialog>
  );
}

function LeadPage({
  lead,
  open,
  board,
  people,
  canAssign,
  targets,
  history,
  onHistory,
  full,
  onFull,
  close,
  onDeleted,
  onTrack,
}: {
  lead: LeadData;
  open: boolean;
  board: BoardData;
  people: Person[];
  canAssign: boolean;
  targets: OutreachBoard[];
  history: boolean;
  onHistory: () => void;
  full: boolean;
  onFull: () => void;
  close: () => void;
  onDeleted: () => void;
  onTrack: (id: string, change: MarkChange) => void;
}) {
  const router = useRouter();
  const id = lead.id;

  // What's shown changes at once on an edit, then settles to the board's
  // own copy when it refreshes. Each part follows the board only when the
  // board's copy of it actually changed.
  const [synced, setSynced] = useState(lead);
  const [title, setTitle] = useState(lead.title);
  // property edits not yet on the board's copy: shown over it until a
  // refresh after their save lands, so one save's refresh never flickers another
  const [pending, setPending] = useState<Record<string, { v: unknown; done: boolean }>>({});
  // the bottom row, for Approve all (Messages)
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [stageId, setStageId] = useState(lead.stageId);
  const [assignee, setAssignee] = useState(lead.assignedTo?.id ?? "");
  if (lead !== synced) {
    setSynced(lead);
    if (lead.title !== synced.title) setTitle(lead.title);
    if (lead.values !== synced.values && Object.values(pending).some((p) => p.done)) setPending((cur) => Object.fromEntries(Object.entries(cur).filter(([, p]) => !p.done)));
    if (lead.stageId !== synced.stageId) setStageId(lead.stageId);
    if (lead.assignedTo?.id !== synced.assignedTo?.id) setAssignee(lead.assignedTo?.id ?? "");
  }

  const [events, setEvents] = useState<LeadEventData[] | null>(null);
  const [sent, setSent] = useState<SentData[] | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  // the channel's numbers, read again (Apify, live only) when over a day old
  const [channel, setChannel] = useState<{ stats: ChannelStats | null; at: string | null; reading: boolean } | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // a move that needs a reason (kept while its prompt fades out)
  const [move, setMove] = useState<{ to: string; hint: string; asking: boolean }>({ to: "", hint: "", asking: false });
  const [deleting, setDeleting] = useState(false);
  // details and contacts read as plain text until Edit
  const [editDetails, setEditDetails] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  // a new person, being filled in on the left after the + at the top
  const [adding, setAdding] = useState(false);

  // the record, and what's been sent, each time it opens
  useEffect(() => {
    if (!open) return;
    let live = true;
    // a dropped connection (or a deploy since the page loaded) says so, rather than loading for ever
    getLeadDetails(id)
      .catch(() => ({ error: "This lead's messages couldn't be loaded. Check your connection and open it again." }) as Awaited<ReturnType<typeof getLeadDetails>>)
      .then((r) => {
        if (!live) return;
        if (r.error) return setStatus({ error: r.error });
        setEvents(r.events ?? []);
        setSent(r.sent ?? []);
        setPrepared(r.prepared ?? { drafts: {}, openers: [] });
      });
    return () => {
      live = false;
    };
  }, [id, open]);

  // its channel when it opens: as it stands, and while a read is under way,
  // asked again every 20 seconds; a read that lands has written Subscribers
  // and the rest onto the lead, so the board refreshes then
  useEffect(() => {
    if (!open) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasReading = false;
    const read = async () => {
      const r = await openLeadChannel(id).catch(() => null);
      if (!live || !r || "error" in r) return;
      setChannel({ stats: r.channel, at: r.channelAt, reading: r.reading });
      if (r.reading) {
        wasReading = true;
        timer = setTimeout(read, 20_000);
      } else if (wasReading) router.refresh();
    };
    read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, open, router]);

  // after any save: say so, show the new line on the record (and its own
  // wording, which the move into Ready to reach out reads), refresh the board
  function saved() {
    clearTimeout(statusTimer.current);
    setStatus("saved");
    statusTimer.current = setTimeout(() => setStatus((s) => (s === "saved" ? null : s)), 2000);
    getLeadDetails(id).then((r) => {
      if (r.events) setEvents(r.events);
      if (r.prepared) setPrepared(r.prepared);
    });
    router.refresh();
  }
  async function run<T extends { error?: string }>(work: Promise<T>, undo?: () => void): Promise<T> {
    clearTimeout(statusTimer.current);
    setStatus("saving");
    // a dropped connection, or a deploy since this page loaded
    const res = await work.catch(() => ({ error: "That couldn't be saved. Check your connection and try again." }) as T);
    if (res.error) {
      undo?.();
      setStatus({ error: res.error });
    } else saved();
    return res;
  }

  async function rename(name: string) {
    const next = name.trim().replace(/\s+/g, " ");
    if (!next) return "Give it a name.";
    if (next === lead.title) return;
    setTitle(next);
    const res = await run(renameLead(id, next), () => setTitle(lead.title));
    return res.error;
  }

  const values: Record<string, unknown> = { ...lead.values };
  for (const [f, p] of Object.entries(pending)) {
    if (p.v == null) delete values[f];
    else values[f] = p.v;
  }
  // saved, or not (the change is undone and the reason shows along the bottom)
  function saveValue(fieldId: string, v: unknown): Promise<boolean> {
    setPending((cur) => ({ ...cur, [fieldId]: { v, done: false } }));
    return run(setLeadValue(id, fieldId, v), () =>
      setPending((cur) => {
        const next = { ...cur };
        delete next[fieldId];
        return next;
      }),
    ).then((r) => {
      if (!r.error) setPending((cur) => (cur[fieldId]?.v === v ? { ...cur, [fieldId]: { v, done: true } } : cur));
      return !r.error;
    });
  }

  function assign(userId: string) {
    const before = assignee;
    setAssignee(userId);
    run(assignLead(id, userId || null), () => setAssignee(before));
  }

  // One stage forward moves at once; anything else asks why first
  const order = board.stages.map((s) => s.id);
  const stage = board.stages.find((s) => s.id === stageId);
  function ask(to: string) {
    const from = order.indexOf(stageId);
    const skipped = order.indexOf(to) - from - 1;
    const hint = skipped < 0 ? "This moves it back. Say why, and it stays on the lead's record." : `This skips ${skipped} ${skipped === 1 ? "stage" : "stages"}. Say why, and it stays on the lead's record.`;
    setMove({ to, hint, asking: true });
  }
  // into Replied: who replied and where, before it moves (ReplyDialog)
  const [replying, setReplying] = useState<string | null>(null);
  async function pickStage(to: string) {
    if (to === stageId) return;
    if (asksWhoReplied(board.stages, stageId, to)) return setReplying(to);
    if (moveNeedsReason(board.stages, stageId, to)) return ask(to);
    const from = stageId;
    setStageId(to);
    const res = await run(moveLead(id, to, lastInStage()), () => setStageId(from));
    // the board changed under it since it loaded: ask after all
    if (res.needsReason) {
      setStatus(null);
      ask(to);
    }
  }

  // "day-2" is Day 2; a stage's own key is its name
  // only whoever sets the app up renames a property (lib/scope setsUp)
  const canBuild = useContext(CanBuild);
  const fieldName = (f: FieldData) => !canBuild ? f.name : (
    <EditableName
      name={f.name}
      pencil="hover"
      onSave={async (name) => {
        const res = await renameField(f.id, name);
        if (res.error) return res.error;
        router.refresh();
      }}
    />
  );

  // pins tapped here show at once, ahead of the board's refresh: a detail's,
  // and a links property's pages
  const [pins, setPins] = useState<Record<string, boolean>>({});
  const [pagePins, setPagePins] = useState<Record<string, string[]>>({});
  const fields = board.fields.map((f) => ({ ...f, onCard: f.id in pins ? pins[f.id] : f.onCard, pins: pagePins[f.id] ?? f.pins }));
  function pin(f: FieldData) {
    const on = !f.onCard;
    setPins((p) => ({ ...p, [f.id]: on }));
    run(setFieldFlags(f.id, { onCard: on }), () => setPins((p) => ({ ...p, [f.id]: !on })));
  }
  function pinPage(f: FieldData, url: string, channel: string | null) {
    const before = f.pins;
    const next = togglePagePin(before, url, channel);
    setPagePins((p) => ({ ...p, [f.id]: next }));
    run(setFieldFlags(f.id, { pins: next }), () => setPagePins((p) => ({ ...p, [f.id]: before })));
  }

  // its properties to edit, and its people
  const contactField = board.fields.find((f) => f.kind === "contacts");
  // the people on it, one picked at a time for the whole window
  const contactList = leadPeople(values, board.fields);
  const person = contactList.find((c) => c.id === who) ?? contactList[0] ?? null;
  // Ready to reach out (by place: the stage before Day 1) and every stage
  // after it only once every message is approved and filled in, as moveLead
  // checks (lib/space needsApprovals)
  const start = outreachStart(board.stages);
  const ready = start >= 0 && order.indexOf(stageId) < start ? board.stages[start] : null;
  // typed in the Fill in form (Messages), ahead of its save: filling the last one and moving goes straight on (the save lands first, server actions run one at a time)
  const [typed, setTyped] = useState<Record<string, string>>({});
  // an undo (UndoRedo): what's shown ahead of the board's copy goes, and the record, what's sent and its wording are read again
  useEffect(() => {
    if (!open) return;
    const again = () => {
      setPending({});
      setPins({});
      setPagePins({});
      setTyped({});
      getLeadDetails(id)
        .then((r) => {
          if (r.events) setEvents(r.events);
          if (r.sent) setSent(r.sent);
          if (r.prepared) setPrepared(r.prepared);
        })
        .catch(() => {});
    };
    window.addEventListener("easeus:undo", again);
    return () => window.removeEventListener("easeus:undo", again);
  }, [id, open]);
  // what a move there still waits on; null, nothing
  const missingFor = (toId: string) =>
    needsApprovals(board.stages, toId, stageId)
      ? approvalsMissing(board, { ...lead, vars: leadVars({ ...lead, values, vars: { ...lead.vars, ...typed } }, board.fields) }, prepared ?? { drafts: {}, openers: [] }, contactList, order.indexOf(stageId) < board.stages.findIndex((s) => dayOf(s.name) != null) ? null : lead.email.opens > 0, board.fields.some((f) => f.kind === "contacts"), toId)
      : null;
  // (until its openers and record load, what's approved for each can't be read)
  const left = ready ? (missingFor(ready.id) ?? []) : [];
  const blocked = !!ready && (!prepared || left.length > 0);
  // a move held back says why, as the board does when a card is dropped
  // there, with everything it waits on, one per line
  const [warning, setWarning] = useState<string | null>(null);
  const [held, setHeld] = useState<{ to: string; missing: Unapproved[] }>({ to: "", missing: [] });
  const leftLines = held.missing.length ? unapprovedLines(held.missing) : [];
  // held back for empty fill-ins: once the warning is dismissed, the Fill in form shows them (Messages)
  const [nudge, setNudge] = useState(0);
  function dismissWarning() {
    setWarning(null);
    if (held.missing.some((m) => m.fill)) setNudge((n) => n + 1);
  }
  // whether a move there can go now; if not, the warning says why
  function canGo(to: StageData) {
    const missing = missingFor(to.id);
    if (missing == null || (prepared && !missing.length)) return true;
    const shown = prepared ? missing : [];
    setHeld({ to: to.name, missing: shown });
    setWarning(shown.length ? unapprovedText(shown) : "This lead's messages are still loading. Try again in a moment.");
    return false;
  }
  function moveToReady() {
    if (!ready) return;
    if (!canGo(ready)) return;
    const from = stageId;
    setStageId(ready.id);
    run(moveLead(id, ready.id, lastInStage(), moveNeedsReason(board.stages, from, ready.id) ? "Every message approved." : undefined), () => setStageId(from));
  }
  // what each tab says: the name (else the first address), and a number when two share one
  const seenNames = new Map<string, number>();
  const tabNames = contactList.map((c) => {
    const base = c.name.trim() || c.channels.find((ch) => ch.value.trim())?.value || "Contact";
    const n = (seenNames.get(base.toLowerCase()) ?? 0) + 1;
    seenNames.set(base.toLowerCase(), n);
    return n > 1 ? `${base} · ${n}` : base;
  });
  const allContacts = contactField && Array.isArray(values[contactField.id]) ? (values[contactField.id] as Contact[]) : [];
  // the form closes once it's saved; if it isn't, what was typed is still there to try again
  async function savePerson(c: Contact): Promise<boolean> {
    if (!contactField) return false;
    const known = allContacts.some((p) => p.id === c.id);
    const ok = await saveValue(contactField.id, known ? allContacts.map((p) => (p.id === c.id ? c : p)) : [...allContacts, c]);
    if (ok) {
      setAdding(false);
      setWho(c.id);
    }
    return ok;
  }
  function removePerson(pid: string) {
    if (!contactField) return;
    const rest = allContacts.filter((p) => p.id !== pid);
    saveValue(contactField.id, rest.length ? rest : null);
    setWho(null);
  }

  return (
    <>
      {/* along the top: its name (renamed in place), then its stage, who has
          it, History and the window's size */}
      <div className="mb-3 flex shrink-0 items-start gap-2 px-1">
        {/* the name, then its stage and who has it, wrapping under the name
            when the window is narrow; History and the window's size stay top right */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_14rem] text-lg font-semibold tracking-tight text-foreground">
          <EditableName name={title || lead.title} pencil="hover" wrap onSave={rename} />
        </div>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Menu
            height={340}
            width={280}
            label="Stage"
            buttonClassName={chip(true)}
            button={
              <>
                <span className={`size-2 shrink-0 rounded-full ${stage ? toneOf(stage.color).dot : "bg-neutral-400"}`} />
                <span className="max-w-56 truncate">{stage?.name ?? "No stage"}</span>
              </>
            }
          >
            {(closeMenu) => (
              <>
                <p className="px-2.5 pt-1.5 pb-1 text-[12px] text-muted/80">One stage forward moves at once. Anything else asks why.</p>
                <div className="max-h-72 overflow-y-auto">
                  {board.stages.map((s, i) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        closeMenu();
                        // Ready to reach out and each day: not until what's still to go out is approved
                        if (!canGo(s)) return;
                        pickStage(s.id);
                      }}
                      className="menu-item px-2 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <StagePill name={s.name} color={s.color} />
                      {s.id === stageId ? <Check size={13} className="ml-auto shrink-0 text-accent" /> : i === order.indexOf(stageId) + 1 && <span className="ml-auto shrink-0 text-[12px] text-muted">Next</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
          </Menu>
          {canAssign && (
            <Dropdown
              pill={{ icon: <User size={12} className="text-emerald-400" /> }}
              value={assignee}
              placeholder="Assignee"
              onChange={assign}
              options={[
                ...people.map((p) => ({ value: p.id, label: p.name })),
                ...(lead.assignedTo && !people.some((p) => p.id === lead.assignedTo!.id) ? [{ value: lead.assignedTo.id, label: lead.assignedTo.name }] : []),
              ]}
            />
          )}
          {/* who handed it to whom is in History, with every hand-off (not repeated up here) */}
        </span>
        </div>
        {/* as tall as the stage and assignee beside it, so History sits on their line */}
        <span className="flex h-[30px] shrink-0 items-center gap-1">
          <button type="button" onClick={onHistory} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-hover hover:text-foreground">
            <ChevronRight size={13} className={`transition-transform duration-300 ${history ? "rotate-90" : ""}`} />
            History
          </button>
          <button
            type="button"
            onClick={onFull}
            aria-label={full ? "Exit full screen" : "Full screen"}
            title={full ? "Exit full screen" : "Full screen"}
            className="shrink-0 rounded-md p-1.5 text-muted hover:bg-hover hover:text-foreground"
          >
            {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </span>
      </div>

      {/* under it, its people, one picked at a time (the profile and the
          messages both follow the one picked); + adds another */}
      {contactField && (
        <div className="mb-3 flex shrink-0 flex-wrap items-center gap-1.5 px-1 max-lg:flex-nowrap">
          {(contactList.length > 0 || adding) && (
            <div role="tablist" aria-label="Contacts" className="flex w-fit max-w-full flex-wrap items-center gap-1 rounded-full bg-white/[0.04] p-1 ring-1 ring-white/[0.07] max-lg:min-w-0 max-lg:flex-nowrap max-lg:overflow-x-auto">
              {contactList.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={!adding && c.id === person?.id}
                  onClick={() => {
                    setAdding(false);
                    setWho(c.id);
                  }}
                  className="seg flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium max-lg:shrink-0 max-lg:whitespace-nowrap"
                >
                  <User size={12} className="shrink-0 text-muted" />
                  {tabNames[i]}
                  {c.role && <span className="font-normal text-muted max-md:max-w-36 max-md:truncate">{c.role}</span>}
                </button>
              ))}
              {adding && (
                <button type="button" role="tab" aria-selected className="seg fade-in flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium max-lg:shrink-0 max-lg:whitespace-nowrap">
                  <User size={12} className="shrink-0 text-muted" />
                  New contact
                </button>
              )}
            </div>
          )}
          {!adding && (
            <button
              type="button"
              onClick={() => {
                setAdding(true);
              }}
              aria-label="Add a contact"
              title="Add a contact"
              className="flex size-7 items-center justify-center rounded-full text-muted ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.06] hover:text-foreground max-lg:shrink-0"
            >
              <Plus size={14} />
            </button>
          )}
        </div>
      )}

      {/* flex-auto, not flex-1: in a dialog with no set height, Safari (the
          Dock app) gives a 0-based flex item no height at all */}
      <div className="flex min-h-0 flex-auto">
        {/* (on a phone or tablet, History takes its place) */}
        <div className={`flex min-w-0 shrink flex-col ${full ? "flex-1" : "w-[39rem]"} ${history ? "max-lg:hidden" : ""}`}>
          {/* the messages, with everything known about it beside them */}
          <Messages
            lead={{ ...lead, values }}
            board={board}
            stageId={stageId}
            sent={sent}
            prepared={prepared}
            onMark={(c) => onTrack(id, c)}
            onSaved={saved}
            bar={bar}
            person={person}
            nudge={nudge}
            typed={typed}
            setTyped={setTyped}
            aside={
              <LeadProfile
                title={title || lead.title}
                // as soon as it's typed in the Fill in form, ahead of the save
                podcast={podcastName({ title: title || lead.title, vars: { ...lead.vars, ...typed } })}
                fields={fields}
                values={values}
                person={person}
                channel={channel}
                editingDetails={editDetails}
                onEditDetails={() => setEditDetails((e) => !e)}
                fieldLabel={fieldName}
                onSaveValue={saveValue}
                adding={adding}
                onCancelAdd={() => setAdding(false)}
                onSavePerson={savePerson}
                onRemovePerson={removePerson}
                onPin={canBuild ? pin : undefined}
                onPinPage={canBuild ? pinPage : undefined}
              />
            }
          />
        </div>

        {/* beside it, the same height: every stage it has been through */}
        <div inert={!history} className={`relative shrink-0 overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${history ? "w-[min(21rem,40vw)] opacity-100 max-lg:w-full" : "w-0 opacity-0"}`}>
          {/* a panel like the two beside it: same top, same corners, its name inside as theirs are */}
          <div className="absolute inset-y-0 left-0 flex w-[min(21rem,40vw)] flex-col pl-4 max-lg:w-full max-lg:pl-0">
            <div className="panel-soft min-h-0 flex-1 overflow-y-auto rounded-2xl px-5 py-5">
              <p className="mb-3 text-[11px] font-medium tracking-wide text-muted uppercase">History</p>
              {events ? <LeadHistory events={events} flat /> : <p className="text-xs text-muted">Loading the record…</p>}
            </div>
          </div>
        </div>
      </div>

      {/* along the bottom: delete, who added it, Close */}
      {/* (a phone: the moves go onto a second row) */}
      <div className="mt-3 flex shrink-0 items-center gap-3 border-t border-border pt-3 max-sm:flex-wrap max-sm:gap-y-1.5">
        <button type="button" onClick={() => setDeleting(true)} aria-label="Delete lead" title="Delete lead" className="shrink-0 rounded-md p-1.5 text-muted hover:text-red-400">
          <Trash2 size={14} />
        </button>
        <p className="min-w-0 flex-1 truncate text-xs text-muted">
          {status === "saving" ? (
            "Saving…"
          ) : status === "saved" ? (
            <span className="fade-in inline-flex items-center gap-1">
              <Check size={12} /> Saved
            </span>
          ) : status && typeof status === "object" ? (
            <span role="alert" className="text-red-300">
              {status.error}
            </span>
          ) : (
            <>
              Added {dateOf(lead.createdAt)} by {lead.createdBy.name}
              {lead.editedByName && lead.editedAt && (
                <>
                  {" "}
                  · edited by {lead.editedByName}, {formatDateTime(lead.editedAt)}
                </>
              )}
            </>
          )}
        </p>
        {(ready || targets.length > 0) && <span aria-hidden className="hidden basis-full max-sm:order-1 max-sm:block" />}
        {/* Approve all (Messages puts it here) */}
        <span ref={setBar} className="contents" />
        {ready && (
          <button type="button" onClick={moveToReady} className={`btn fade-in min-w-0 max-sm:order-2 max-sm:flex-1 ${blocked ? "btn-ghost" : "btn-glow"}`}>
            <span className="truncate">Move to {ready.name}</span>
          </button>
        )}
        <Warning text={warning && leftLines.length ? `Before ${held.to}:` : warning} lines={warning ? leftLines : undefined} label="Not yet" onClose={dismissWarning} />
        {/* to another board, or a Leads tab (Abhishek, 3 Nov 2026) */}
        {targets.length > 0 && (
          <Menu
            height={320}
            width={260}
            align="end"
            popup="menu"
            className="max-sm:order-2 max-sm:ml-auto"
            buttonClassName="btn btn-ghost shrink-0"
            button={
              <>
                <ArrowRightLeft size={14} /> Move to board
              </>
            }
          >
            {(closeMenu) => (
              <div className="max-h-72 overflow-y-auto">
                {[...new Set(targets.map((t) => t.portal))].map((portal) => (
                  <div key={portal} role="group" aria-label={portal}>
                    <p className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted uppercase">{portal}</p>
                    {targets
                      .filter((t) => t.portal === portal)
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          role="menuitem"
                          onClick={async () => {
                            closeMenu();
                            const res = await run(moveLeadTo(id, t.id));
                            if (!res.error) onDeleted();
                          }}
                          className="menu-item px-2.5 py-1.5 text-sm"
                        >
                          <span className="min-w-0 flex-1 truncate">{t.name}</span>
                        </button>
                      ))}
                  </div>
                ))}
              </div>
            )}
          </Menu>
        )}
        <button type="button" onClick={close} className="btn btn-ghost shrink-0">
          Close
        </button>
      </div>

      <ReasonDialog
        open={move.asking}
        title={`Move to ${board.stages.find((s) => s.id === move.to)?.name ?? "that stage"}?`}
        hint={move.hint}
        confirm="Move"
        placeholder="Why is it moving?"
        onCancel={() => setMove((m) => ({ ...m, asking: false }))}
        onConfirm={async (reason) => {
          const res = await moveLead(id, move.to, lastInStage(), reason);
          if (res.error) return res.error;
          setStageId(move.to);
          setMove((m) => ({ ...m, asking: false }));
          saved();
        }}
      />
      <ReplyDialog
        open={!!replying}
        lead={lead}
        fields={board.fields}
        to={board.stages.find((s) => s.id === replying)?.name ?? "Replied"}
        onCancel={() => setReplying(null)}
        onConfirm={async (reply) => {
          if (!replying) return;
          const to = replying;
          const res = await moveLead(id, to, lastInStage(), undefined, reply).catch(() => ({ error: "That move couldn't be saved. Check your connection and try again." }));
          if (res.error) return res.error;
          setStageId(to);
          setReplying(null);
          saved();
        }}
      />
      <ReasonDialog
        open={deleting}
        danger
        title={`Delete “${lead.title}”?`}
        hint="Its record is kept with what was deleted, and it can be put back."
        confirm="Delete lead"
        onCancel={() => setDeleting(false)}
        onConfirm={async (reason) => {
          const res = await deleteLead(id, reason);
          if (res.error) return res.error;
          setDeleting(false);
          onDeleted();
          router.refresh();
        }}
      />
    </>
  );
}
