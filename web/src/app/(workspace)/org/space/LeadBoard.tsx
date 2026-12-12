"use client";

import { Fragment, useState } from "react";
import { flushSync } from "react-dom";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, ChevronDown, Eye, Plus, Trash2 } from "lucide-react";
import { asksWhoReplied, dayOf, moveNeedsReason, phaseKey, SECTIONS, stageSections, toneOf, type BoardData, type LeadData, type MarkChange, type ReplyInput, type Section, type StageData, tracksOutreach } from "@/lib/space";
import { sortBetween } from "@/lib/reorder";
import { DEPT } from "@/lib/scope";
import { createStage, deleteStage, moveLead, orderStages, renameStage, reorderLead } from "./actions";
import { ReasonDialog } from "./ReasonDialog";
import { ReplyDialog } from "./ReplyDialog";
import { LeadCard } from "./LeadCard";
import { ImportLeads } from "./ImportLeads";
import { Warning } from "./Warning";
import { NewLead } from "./NewLead";
import { PAGE, usePaging } from "./paging";
import { EditableName } from "../../EditableName";
import { MENU_ITEM, MoreMenu } from "../../MoreMenu";
import { Reveal } from "../../Reveal";
import { scrollPageNearEdge } from "../../StickyColumns";

const OFFLINE = "That couldn't be saved. Check your connection and try again.";
const COLUMN = "w-[15rem] shrink-0";
const QUIET_ROW = "flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-sm text-muted transition-colors hover:bg-foreground/[0.05] hover:text-foreground";

// A group's Show more: the next 10 ease in under the last, so the page stays
// where it is. The last one takes the button away, so focus moves on to the
// first lead it brought in rather than dropping to the top of the page.
export function ShowMore({ onMore }: { onMore: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        const button = e.currentTarget;
        // what the new leads come in after (in the table, the row before the button's own)
        const before = (button.closest("tr") ?? button).previousElementSibling;
        flushSync(onMore);
        if (button.isConnected) return;
        const first = before?.nextElementSibling;
        const focusable = "button, [tabindex]";
        (first?.matches(focusable) ? (first as HTMLElement) : first?.querySelector<HTMLElement>(focusable))?.focus();
      }}
      className={`${QUIET_ROW} justify-center`}
    >
      <ChevronDown size={14} /> Show more
    </button>
  );
}

const without = <T,>(map: Record<string, T>, id: string) => Object.fromEntries(Object.entries(map).filter(([k]) => k !== id));

// Where in a column a card dropped at `y` lands: before the first other
// card whose middle is below the pointer, or at the end
function indexAt(column: HTMLElement, y: number, dragId: string) {
  const cards = [...column.querySelectorAll<HTMLElement>("[data-lead-id]")].filter((el) => el.dataset.leadId !== dragId);
  const i = cards.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return y < r.top + r.height / 2;
  });
  return i < 0 ? cards.length : i;
}

// A field that adds something on Enter and goes away on Escape (or when
// left empty). It stays up showing the error if the save fails.
function InlineInput({
  placeholder,
  className,
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  className: string;
  onSubmit: (value: string) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const v = value.trim();
    if (!v) return onCancel();
    setBusy(true);
    setError(null);
    const err = await onSubmit(v);
    setBusy(false);
    if (err) setError(err);
  }

  return (
    <div className={`fade-in ${className}`}>
      <input
        autoFocus
        value={value}
        disabled={busy}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => !value.trim() && !busy && onCancel()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        className="w-full bg-transparent text-sm text-foreground outline-none! placeholder:text-muted/60 disabled:opacity-60"
      />
      {busy && <p className="fade-in mt-1 text-[12px] text-muted">Adding…</p>}
      {error && (
        <p role="alert" className="fade-in mt-1.5 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

// What the board shows ahead of the server: moves, reorders, stage colours,
// names and order. A refresh brings a new `board`, and with it the
// server's word, so these are dropped then.
type Local = {
  for: BoardData;
  moved: Record<string, { stageId: string; sortOrder: number }>;
  order: string[] | null;
  patch: Record<string, Partial<StageData>>;
};
const fresh = (board: BoardData): Local => ({ for: board, moved: {}, order: null, patch: {} });

// The board, Notion-style: a column per stage in a row that scrolls
// sideways. Cards drag between and within columns (one step forward is
// free; anything else asks why), each column adds a lead at its foot, and
// stages are (for builders: lib/scope setsUp) renamed, recoloured, added, moved and
// deleted from their headers. A board with a day sequence is a row per
// section (In process, Replied), each folded by its name. A column shows 10 cards, and 10 more on each Show more.
export function LeadBoard({
  board,
  ownerId = null,
  leads,
  canBuild,
  canAddStage,
  filterKey,
  hideEmpty,
  onShowEmpty,
  onOpen,
  onTrack,
}: {
  board: BoardData;
  // whose portal it is, for Level 1: leads imported here are theirs
  ownerId?: string | null;
  // the board's leads after the search and filters
  leads: LeadData[];
  // changes with the search and filters, taking each column back to its first 10
  filterKey: string;
  canBuild: boolean;
  // the "Add a stage" button: everyone in Sales too (lib/scope addsStages)
  canAddStage: boolean;
  hideEmpty: boolean;
  onShowEmpty: () => void;
  onOpen: (id: string) => void;
  // a lead's opens or reply, tapped on its card
  onTrack?: (id: string, change: MarkChange) => void;
}) {
  const router = useRouter();
  // Sales boards import their leads (add_leads is Sales only); the rest add them one at a time
  const sales = useParams<{ slug: string }>().slug === DEPT.sales;
  const [local, setLocal] = useState(() => fresh(board));
  const live = local.for === board ? local : fresh(board);
  const update = (fn: (l: Local) => Partial<Local>) =>
    setLocal((prev) => {
      const l = prev.for === board ? prev : fresh(board);
      return { ...l, ...fn(l) };
    });

  const [drag, setDrag] = useState<string | null>(null);
  // a stage being dragged to a new place, and the column it's over
  const [dragStage, setDragStage] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  // the dragged stage's column height, for the shadow that shows where it will land
  const [stageHeight, setStageHeight] = useState(0);
  // the dragged card's height, for the slot that shows where it will land
  const [dragHeight, setDragHeight] = useState(0);
  const [over, setOver] = useState<{ stageId: string; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newStageAt, setNewStageAt] = useState<number | null>(null);
  // held after closing too, so the dialogs keep their words while they fade
  const [asking, setAsking] = useState<{ open: boolean; lead: LeadData; from: StageData; to: StageData; sortOrder: number; at: number } | null>(null);
  const [removing, setRemoving] = useState<{ open: boolean; stage: StageData } | null>(null);
  // into Replied: who replied and where, before it moves (ReplyDialog)
  const [replying, setReplying] = useState<{ open: boolean; lead: LeadData; to: StageData; sortOrder: number; at: number } | null>(null);
  // how many cards each column shows, and the sections folded away
  const paging = usePaging(filterKey);
  const [folded, setFolded] = useState<Set<Section>>(() => new Set());
  const flip = <T,>(set: Set<T>, key: T) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  const byId = new Map(board.stages.map((s) => [s.id, s]));
  const stages: StageData[] = (live.order ?? board.stages.map((s) => s.id)).flatMap((id) => {
    const s = byId.get(id);
    return s ? [{ ...s, ...live.patch[id] }] : [];
  });
  const order = stages.map((s) => s.id);
  const shown = leads.map((l) => (live.moved[l.id] ? { ...l, ...live.moved[l.id] } : l));
  // the day (or stage) a lead is on; the card works out each contact's platform there
  const dayOfLead = (lead: LeadData) => {
    const st = board.stages.find((s) => s.id === lead.stageId);
    if (!st) return undefined;
    const d = dayOf(st.name);
    return { key: phaseKey(st), name: d == null ? st.name : `Day ${d}`, day: d };
  };
  const columnOf = (stageId: string) => shown.filter((l) => l.stageId === stageId).sort((a, b) => a.sortOrder - b.sortOrder);

  // ---- leads ----
  const endDrag = () => {
    setDrag(null);
    setOver(null);
  };

  // `at` is its place in the new column, which grows by one when that's
  // past its last card showing, to keep the lead in view
  async function move(id: string, stageId: string, sortOrder: number, at: number, reason?: string, reply?: ReplyInput) {
    paging.atLeast(stageId, at + 1);
    update((l) => ({ moved: { ...l.moved, [id]: { stageId, sortOrder } } }));
    const res = await moveLead(id, stageId, sortOrder, reason, reply).catch(() => ({ error: OFFLINE, needsReason: false }));
    if (res.error) update((l) => ({ moved: without(l.moved, id) }));
    else router.refresh();
    return res;
  }

  // within a column: nothing else on the page changes, so no refresh
  async function reorder(lead: LeadData, sortOrder: number) {
    update((l) => ({ moved: { ...l.moved, [lead.id]: { stageId: lead.stageId, sortOrder } } }));
    const res = await reorderLead(lead.id, sortOrder).catch(() => ({ error: OFFLINE }));
    if (res.error) {
      update((l) => ({ moved: without(l.moved, lead.id) }));
      setError(res.error);
    }
  }

  function drop(stage: StageData, e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    const id = drag;
    endDrag();
    const lead = shown.find((l) => l.id === id);
    if (!id || !lead) return;
    const col = columnOf(stage.id);
    const rest = col.filter((l) => l.id !== id);
    const index = indexAt(e.currentTarget, e.clientY, id);
    const sortOrder = sortBetween(rest[index - 1]?.sortOrder, rest[index]?.sortOrder);
    if (lead.stageId === stage.id) {
      if (col[index]?.id !== id) reorder(lead, sortOrder);
      return;
    }
    const from = stages.find((s) => s.id === lead.stageId);
    // into Replied: who and where first; that's its reason too
    if (asksWhoReplied(stages, lead.stageId, stage.id)) return setReplying({ open: true, lead, to: stage, sortOrder, at: index });
    if (from && moveNeedsReason(stages, lead.stageId, stage.id)) return setAsking({ open: true, lead, from, to: stage, sortOrder, at: index });
    move(id, stage.id, sortOrder, index).then((res) => {
      // the stages changed under us and this now skips one: ask after all
      if (res.needsReason && from) setAsking({ open: true, lead, from, to: stage, sortOrder, at: index });
      else if (res.error) setError(res.error);
    });
  }

  // ---- stages ----
  // a stage's new place: the whole order, saved in one go
  async function renumber(ids: string[]) {
    update(() => ({ order: ids }));
    const res = await orderStages(board.id, ids).catch(() => ({ error: OFFLINE }));
    if (res.error) {
      update(() => ({ order: null }));
      setError(res.error);
      return;
    }
    router.refresh();
  }

  function shiftStage(id: string, by: 1 | -1) {
    const ids = [...order];
    const i = ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    renumber(ids);
  }

  async function addStage(name: string, at: number) {
    const res = await createStage(board.id, name, undefined, at > 0 ? order[at - 1] : null).catch(() => ({ error: OFFLINE, stage: undefined }));
    if (res.error || !res.stage) return res.error ?? OFFLINE;
    setNewStageAt(null);
    // a stage can only be added after another, so a new first one is moved to the front
    if (at === 0 && order.length) await renumber([res.stage.id, ...order]);
    else router.refresh();
  }

  async function patchStage(id: string, change: Partial<StageData>, save: () => Promise<{ error?: string }>) {
    update((l) => ({ patch: { ...l.patch, [id]: { ...l.patch[id], ...change } } }));
    const res = await save().catch(() => ({ error: OFFLINE }));
    if (res.error) {
      update((l) => ({ patch: without(l.patch, id) }));
      return res.error;
    }
    router.refresh();
  }

  function stageMenu(stage: StageData, i: number, close: () => void) {
    return (
      <>
        {canBuild && (
          <>
            <button
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                close();
                setNewStageAt(i);
              }}
            >
              <ArrowLeftToLine size={14} className="text-muted" /> Insert stage left
            </button>
            <button
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                close();
                setNewStageAt(i + 1);
              }}
            >
              <ArrowRightToLine size={14} className="text-muted" /> Insert stage right
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={i === 0}
              className={MENU_ITEM}
              onClick={() => {
                close();
                shiftStage(stage.id, -1);
              }}
            >
              <ArrowLeft size={14} className="text-muted" /> Move left
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={i === stages.length - 1}
              className={MENU_ITEM}
              onClick={() => {
                close();
                shiftStage(stage.id, 1);
              }}
            >
              <ArrowRight size={14} className="text-muted" /> Move right
            </button>
            <div className="my-1 h-px bg-border" />
            <button
              type="button"
              role="menuitem"
              className={`${MENU_ITEM} text-red-400!`}
              onClick={() => {
                close();
                setRemoving({ open: true, stage });
              }}
            >
              <Trash2 size={14} /> Delete stage
            </button>
          </>
        )}
      </>
    );
  }

  // a stage dropped on another takes its place
  function dropStage(target: StageData) {
    const id = dragStage;
    setDragStage(null);
    setOverStage(null);
    if (!id || id === target.id) return;
    const from = order.indexOf(id);
    const to = order.indexOf(target.id);
    const ids = order.filter((x) => x !== id);
    ids.splice(ids.indexOf(target.id) + (to > from ? 1 : 0), 0, id);
    renumber(ids);
  }
  // While a stage is dragged, a shadow its size shows where it will land:
  // before the column it's over when moving left, after it moving right
  const shadowAt = (id: string): "before" | "after" | null => {
    if (!dragStage || overStage !== id || dragStage === id) return null;
    return order.indexOf(id) < order.indexOf(dragStage) ? "before" : "after";
  };
  const stageShadow = <div key="stage-shadow" aria-hidden style={{ height: stageHeight || 96 }} className={`${COLUMN} fade-in rounded-xl border border-dashed border-white/15 bg-white/[0.03]`} />;
  // a stage being dragged can land on another's header or its cards
  const stageDrop = (stage: StageData) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragStage) return;
      e.preventDefault();
      if (overStage !== stage.id) setOverStage(stage.id);
    },
    onDrop: (e: React.DragEvent) => {
      if (!dragStage) return;
      e.preventDefault();
      e.stopPropagation();
      dropStage(stage);
    },
  });

  // The stage's header: a quiet pill with its name and count. Level 1 and 2
  // drag it to move the stage, and get its menu.
  function header(stage: StageData, i: number, count: number) {
    const tone = toneOf(stage.color);
    const target = !!dragStage && overStage === stage.id && dragStage !== stage.id;
    return (
      <div
        {...stageDrop(stage)}
        draggable={canAddStage}
        onDragStart={(e) => {
          if (!canAddStage) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", stage.id);
          setStageHeight(Math.min(e.currentTarget.parentElement?.offsetHeight ?? 0, 420));
          setDragStage(stage.id);
        }}
        onDragEnd={() => {
          setDragStage(null);
          setOverStage(null);
        }}
        title={canAddStage ? "Drag to move this stage" : stage.name}
        className={`mist-tint flex h-8 min-w-0 items-center gap-2 rounded-full border pr-1 pl-2.5 text-xs font-medium transition-[opacity,box-shadow] ${tone.pill} ${canAddStage ? "cursor-grab active:cursor-grabbing" : ""} ${
          target ? "ring-2 ring-accent/60" : ""
        }`}
      >
        <span className={`size-1.5 shrink-0 rounded-full ${tone.dot}`} />
        <span className="flex min-w-0 flex-1" title={stage.name}>
          {canBuild ? <EditableName name={stage.name} pencil="hover" onSave={(name) => patchStage(stage.id, { name }, () => renameStage(stage.id, name))} /> : <span className="truncate">{stage.name}</span>}
        </span>
        <span className="shrink-0 px-1 text-muted tabular-nums">{count}</span>
        {canBuild && (
          <MoreMenu label={`${stage.name} options`} height={220}>
            {(close) => stageMenu(stage, i, close)}
          </MoreMenu>
        )}
      </div>
    );
  }

  // A stage's cards: drop a card in, drag one out; the first stage adds leads.
  // While a card is dragged, only a slot of its size shows where it will land.
  function body(stage: StageData, i: number, col: LeadData[], short: boolean) {
    const list = col.slice(0, paging.limit(stage.id));
    const isOver = !!drag && over?.stageId === stage.id;
    const rest = list.filter((l) => l.id !== drag);
    // the slot, unless dropping there would leave the card where it is
    const from = list.findIndex((l) => l.id === drag);
    const slotAt = isOver && over.index !== from ? over.index : -1;
    const slot = <div key="slot" style={{ height: dragHeight || 56 }} className="shrink-0 rounded-xl border border-dashed border-white/15 bg-white/[0.03]" />;
    return (
      <section
        aria-label={stage.name}
        onDragOver={(e) => {
          if (dragStage) return stageDrop(stage).onDragOver(e);
          if (!drag) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const index = indexAt(e.currentTarget, e.clientY, drag);
          if (!isOver || over.index !== index) setOver({ stageId: stage.id, index });
        }}
        onDrop={(e) => (dragStage ? stageDrop(stage).onDrop(e) : drop(stage, e))}
        // in sections, rows sit one under another: no tall empty columns
        className={`flex min-w-0 flex-col gap-2 ${short ? "min-h-24" : "min-h-[60vh]"}`}
      >
        {/* every lead starts here, at the first stage */}
        {i === 0 && (sales ? <ImportLeads board={board} ownerId={ownerId} /> : <NewLead boardId={board.id} onCreated={onOpen} />)}
        {list.map((lead, n) => (
          <Fragment key={lead.id}>
            {slotAt >= 0 && rest[slotAt]?.id === lead.id && slot}
            <div
              data-lead-id={lead.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", lead.id);
                setDragHeight(e.currentTarget.offsetHeight);
                setDrag(lead.id);
              }}
              // always fires, wherever the drop lands (or Escape), so a
              // card is never left faded
              onDragEnd={endDrag}
              className={drag === lead.id ? "opacity-35" : n >= PAGE ? "fade-in" : ""}
            >
              <LeadCard lead={lead} board={board} onOpen={onOpen} tracks={tracksOutreach(board.stages, lead)} day={dayOfLead(lead)} onTrack={onTrack} />
            </div>
          </Fragment>
        ))}
        {slotAt >= 0 && slotAt >= rest.length && slot}
        {col.length > list.length && <ShowMore onMore={() => paging.more(stage.id)} />}
      </section>
    );
  }

  const counts = new Map(stages.map((s) => [s.id, columnOf(s.id)]));
  // the board's sections, each a row of its stages (by their place on the
  // board); without a day sequence, one row
  const sectionOf = stageSections(stages);
  const groups: { key: Section | null; at: number[] }[] = sectionOf
    ? (Object.keys(SECTIONS) as Section[]).map((key) => ({ key, at: stages.flatMap((_, i) => (sectionOf[i] === key ? [i] : [])) })).filter((g) => g.at.length)
    : [{ key: null, at: stages.map((_, i) => i) }];
  const isOpen = (key: Section | null) => !key || !folded.has(key);
  // the first stage of each section always shows, empty or not
  const firsts = new Set(groups.map((g) => g.at[0]));
  const showsStage = (i: number) => !hideEmpty || firsts.has(i) || !!counts.get(stages[i].id)?.length;
  const hidden = stages.filter((_, i) => !showsStage(i)).length;
  // the last row showing ends with adding a stage
  const last = groups.filter((g) => isOpen(g.key)).pop();
  const stageInput = (at: number) => (
    <div key={`new-${at}`} className={`${COLUMN}`}>
      <InlineInput placeholder="Stage name, then Enter" className="rounded-full border border-border bg-surface-2 px-3 py-1.5 text-xs" onSubmit={(name) => addStage(name, at)} onCancel={() => setNewStageAt(null)} />
    </div>
  );

  // a row of stages that scrolls sideways (a trackpad, or Shift and the
  // wheel). It runs out to the page's own edges (its padding taken back),
  // so stages scrolled sideways fade out softly in the margin rather than
  // being cut off in mid air; the room above keeps a card's focus ring and
  // hover lift whole. (Menus open in the top layer, so the fade never
  // touches them.) In a section's card it stays inside the card, fading at
  // the card's own edges.
  const row = (at: number[], end: boolean, inCard: boolean) => (
    <div
      // a stage let go anywhere in the row (a gap, the shadow) lands where the shadow shows
      onDrop={(e) => {
        const target = dragStage && stages.find((s) => s.id === overStage);
        if (!target) return;
        e.preventDefault();
        dropStage(target);
      }}
      onDragOver={(e) => {
        if (dragStage && overStage) e.preventDefault();
        if (!drag && !dragStage) return;
        // follow a dragged card to a stage off to the side, or down the page
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left + 80) e.currentTarget.scrollLeft -= 18;
        else if (e.clientX > r.right - 80) e.currentTarget.scrollLeft += 18;
        scrollPageNearEdge(e);
      }}
      className={
        inCard
          ? "overflow-x-auto px-4 pt-3 pb-4 [mask-image:linear-gradient(to_right,transparent,#000_1rem,#000_calc(100%_-_1rem),transparent)]"
          : "overflow-x-auto px-(--page-pad) pt-1.5 pb-4 [mask-image:linear-gradient(to_right,transparent,#000_var(--page-pad),#000_calc(100%_-_var(--page-pad)),transparent)]"
      }
    >
      <div className="flex w-max items-start gap-3">
        {at.map((i) => {
          const stage = stages[i];
          const col = counts.get(stage.id) ?? [];
          return (
            <Fragment key={stage.id}>
              {newStageAt === i && stageInput(i)}
              {shadowAt(stage.id) === "before" && stageShadow}
              {showsStage(i) && (
                <div className={`${COLUMN} flex flex-col gap-2 transition-opacity duration-200 ${dragStage === stage.id ? "opacity-35" : ""}`}>
                  {header(stage, i, col.length)}
                  {body(stage, i, col, !!sectionOf)}
                </div>
              )}
              {shadowAt(stage.id) === "after" && stageShadow}
            </Fragment>
          );
        })}
        {end && newStageAt === stages.length && stageInput(stages.length)}
        {end && (canAddStage || hidden > 0) && newStageAt === null && (
          <div className="flex w-44 shrink-0 flex-col gap-2">
            {canAddStage && (
              <button
                type="button"
                onClick={() => {
                  // a new stage goes at the end: every section open to show it
                  setFolded(new Set());
                  setNewStageAt(stages.length);
                }}
                className={QUIET_ROW}
              >
                <Plus size={14} /> Add a stage
              </button>
            )}
            {hidden > 0 && (
              <button type="button" onClick={onShowEmpty} title="Show the empty stages" className={QUIET_ROW}>
                <Eye size={14} className="shrink-0" /> Show {hidden} empty
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div className="flex flex-col gap-4">
        {groups.map((g) =>
          g.key ? (
            // a section: its own card, its name and how many leads it holds
            // on a bar (a tap folds it), a line, then its row of stages
            <section key={g.key} aria-label={SECTIONS[g.key]} className="min-w-0 rounded-2xl border border-white/[0.07] bg-foreground/[0.02]">
              <button
                type="button"
                aria-expanded={isOpen(g.key)}
                onClick={() => setFolded((f) => flip(f, g.key as Section))}
                className="flex w-full items-center gap-2 rounded-2xl px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-white/[0.02]"
              >
                <ChevronDown size={15} className={`shrink-0 text-muted transition-transform duration-300 ${isOpen(g.key) ? "" : "-rotate-90"}`} />
                {SECTIONS[g.key]}
                <span className="rounded-full bg-white/[0.06] px-2 py-px text-xs font-normal text-muted tabular-nums">{g.at.reduce((n, i) => n + (counts.get(stages[i].id)?.length ?? 0), 0)}</span>
              </button>
              <Reveal open={isOpen(g.key)}>
                <div className="border-t border-white/[0.06]">{row(g.at, g === last, true)}</div>
              </Reveal>
            </section>
          ) : (
            <div key="all" className="-mx-(--page-pad) -mt-1.5">
              {row(g.at, g === last, false)}
            </div>
          ),
        )}
      </div>

      <ReasonDialog
        open={!!asking?.open}
        title={asking ? `Move ${asking.lead.title} from ${asking.from.name} to ${asking.to.name}?` : ""}
        hint="It's skipping a stage or going back, so say why. It stays on the lead's record."
        confirm="Move"
        onCancel={() => setAsking((a) => a && { ...a, open: false })}
        onConfirm={async (reason) => {
          if (!asking) return;
          const res = await move(asking.lead.id, asking.to.id, asking.sortOrder, asking.at, reason);
          if (res.error) return res.error;
          setAsking((a) => a && { ...a, open: false });
        }}
      />

      <ReplyDialog
        open={!!replying?.open}
        lead={replying?.lead ?? null}
        fields={board.fields}
        to={replying?.to.name ?? "Replied"}
        onCancel={() => setReplying((r) => r && { ...r, open: false })}
        onConfirm={async (reply) => {
          if (!replying) return;
          const res = await move(replying.lead.id, replying.to.id, replying.sortOrder, replying.at, undefined, reply);
          if (res.error) return res.error;
          setReplying((r) => r && { ...r, open: false });
        }}
      />

      <ReasonDialog
        open={!!removing?.open}
        danger
        title={removing ? `Delete the ${removing.stage.name} stage?` : ""}
        hint="Only an empty stage can be deleted. It goes to the bin with your reason."
        confirm="Delete stage"
        onCancel={() => setRemoving((r) => r && { ...r, open: false })}
        onConfirm={async (reason) => {
          if (!removing) return;
          const res = await deleteStage(removing.stage.id, reason).catch(() => ({ error: OFFLINE }));
          if (res.error) return res.error;
          setRemoving((r) => r && { ...r, open: false });
          router.refresh();
        }}
      />

      <Warning text={error} onClose={() => setError(null)} />
    </>
  );
}
