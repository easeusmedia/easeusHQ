"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { topLayer, usePopover, useCloseOnScroll } from "./popover";
import { useRouter } from "next/navigation";
import { ChevronDown, CheckCircle2, Loader2 } from "lucide-react";
import { moveTask } from "./actions";
import { linkProblem, pickLink } from "@/lib/links";
import { STATUS_STYLE, extraFieldFor } from "./TaskCard";
import { stageLabel, stageMeaning } from "@/lib/stages";
import { FrameioOffer, useFrameioCopy } from "./FrameioCopy";
import type { TaskStatus } from "@/lib/workflow";
import { closeOnBackdrop } from "./dialog";
import { GradePicker } from "./GradePicker";
import { Progress } from "./Progress";

// Replaces the old "→ Editing" arrow-buttons with one dropdown per card —
// picking a status calls the exact same moveTask() that dragging the card
// calls, so selecting and dragging really do "work the same".
export function StatusSelect({
  taskId,
  currentStatus,
  options,
  links,
  variant = "block",
  needsGradeOn,
  onGrade,
  workflow,
}: {
  taskId: string;
  currentStatus: TaskStatus;
  options: TaskStatus[];
  links: { frameioLink: string | null; driveLink: string | null };
  // "block" is the full-width control on a board card. "pill" looks exactly
  // like the static StatusBadge it replaces in a list row — same colours,
  // same shape — so a row reads the same as before but the stage is now
  // something you can click and change in place.
  variant?: "block" | "pill";
  // whether moving it here is its first review, which core grades
  needsGradeOn?: (to: TaskStatus) => boolean;
  // the grade given with the move, as it's sent (null if the move fails),
  // so the card can take its colour without waiting
  onGrade?: (grade: string | null) => void;
  // video, design or todo: which stage names and prompts it gets
  workflow?: string | null;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pendingTo, setPendingTo] = useState<TaskStatus | null>(null);
  // what Frame.io has for this task, once the delivery prompt asks. Its
  // copy shows in the prompt, which stays open (Abhishek, 7 Dec 2026); closed,
  // the card shows how far, and opens it again. Delivered, the prompt goes;
  // failed, it comes back saying why (on the card on screen: the Video and
  // Design boards are both there, one hidden).
  const offer = useFrameioCopy(
    { task: taskId },
    { done: () => dialogRef.current?.close(), failed: () => triggerRef.current?.getClientRects().length && reopen("delivered_and_uploaded") },
  );
  const [inputValue, setInputValue] = useState("");
  // a video's first review: the grade it's given, before the move goes through
  const [grading, setGrading] = useState(false);
  const [grade, setGrade] = useState("");
  const [error, setError] = useState<string | null>(null);
  // a move confirmed in the prompt, still going through behind it (a file
  // being copied to Drive can take a while): the pill spins meanwhile
  const [working, setWorking] = useState(false);
  // shown instead of currentStatus — flips the instant you pick something,
  // rather than waiting on the round-trip + router.refresh() to come back.
  // Dragging a card already felt instant via Board's useOptimistic; this
  // dropdown was the one place status changes still had a beat of nothing
  // happening before the whole board jumped.
  const [optimisticStatus, setOptimisticStatus] = useState(currentStatus);
  // Re-syncs to the server's value whenever it changes. This was briefly a
  // render-phase adjustment instead (to avoid painting the stale stage for
  // one frame) and that deadlocked: a board holds dozens of these, one
  // mousedown fires every instance's outside-click handler at once, and the
  // render-phase update turned that fan-out into "Maximum update depth
  // exceeded". The one-frame flash is not worth it.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing to a changed prop; see above for why the render-phase version is worse
  useEffect(() => setOptimisticStatus(currentStatus), [currentStatus]);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  // Resolves to the reason it failed, or null. The caller decides how to
  // show it — always in the prompt below, never as loose text under the
  // pill, which spilled out of list rows and never went away.
  async function commit(to: TaskStatus, extra: Record<string, string> = {}): Promise<string | null> {
    const previous = optimisticStatus;
    setOptimisticStatus(to);
    try {
      const result = await moveTask(taskId, to, extra);
      if (result?.error) {
        setOptimisticStatus(previous);
        return result.error;
      }
      router.refresh();
      return null;
    } catch (err) {
      setOptimisticStatus(previous);
      return err instanceof Error ? err.message : "Couldn't update status.";
    }
  }

  function pick(to: TaskStatus) {
    setOpen(false);
    setError(null);
    const extra = extraFieldFor(to, workflow, !!links.frameioLink);
    const gradeIt = needsGradeOn?.(to) ?? false;
    if (extra || gradeIt) {
      setPendingTo(to);
      setGrading(gradeIt);
      setGrade("");
      offer.open(!!extra && to === "delivered_and_uploaded" && !!links.frameioLink);
      // already has this link on file (e.g. resubmitting after a revision)
      // — prefill it instead of forcing a retype of the same link
      // (a design's one link may be on file as its review link)
      const existing = extra && (extra.field === "frameioLink" || extra.field === "driveLink") ? (links[extra.field] ?? (workflow === "design" ? links.frameioLink : null)) : null;
      setInputValue(existing ?? "");
      dialogRef.current?.showModal();
      return;
    }
    // a move that needs nothing extra can still be refused; say why in the
    // same prompt rather than leaving the pill to snap back unexplained
    commit(to).then((reason) => {
      if (!reason) return;
      setError(reason);
      dialogRef.current?.showModal();
    });
  }

  // The link is checked here, before anything is sent; then the prompt
  // closes at once and the move goes through behind it (Abhishek, 4 Dec
  // 2026). Refused, the prompt comes back saying why, with what was typed.
  async function confirmDialog() {
    if (!pendingTo || working) return;
    const extra = extraFieldFor(pendingTo, workflow, !!links.frameioLink);
    const fields: Record<string, string> = {};
    if (extra) {
      const value = pickLink(inputValue);
      if (!value) return setError(linkProblem(inputValue, extra.label, extra.placeholder));
      fields[extra.field] = value;
    }
    if (grading) {
      if (!grade) return setError("Pick a grade for this video.");
      fields.grade = grade;
    }
    const to = pendingTo;
    setError(null);
    if (fields.grade) onGrade?.(fields.grade);
    dialogRef.current?.close();
    setWorking(true);
    const reason = await commit(to, fields);
    setWorking(false);
    if (!reason) return;
    if (fields.grade) onGrade?.(null);
    reopen(to, reason);
  }
  // a move that went through behind a closed prompt and was refused, or a
  // copy to Drive still going (from its bar on the card)
  function reopen(to: TaskStatus, reason?: string) {
    setPendingTo(to);
    setError(reason ?? null);
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
  }

  // same escape as Dropdown: a board column scrolls its own cards, so an
  // absolute menu on a card near the bottom lost most of its options
  const { position, place } = usePopover(Math.min(320, options.length * 30 + 8));
  const close = useCallback(() => setOpen(false), []);
  useCloseOnScroll(open, close);

  function toggle() {
    if (offer.busy) return reopen("delivered_and_uploaded");
    if (open) return setOpen(false);
    // never narrower than the longest stage name; the pill's menu hangs from
    // its right edge, being wider than the pill
    place(triggerRef.current, { width: 176, align: variant === "pill" ? "end" : "start" });
    setOpen(true);
  }

  const extraField = pendingTo ? extraFieldFor(pendingTo, workflow, !!links.frameioLink) : undefined;
  const { hasOffer, busy: copying, progress } = offer;

  // The "one more thing before this move" prompt (a Frame.io link on submit,
  // the final Drive link on delivery), and the place a refused move explains
  // itself. Shared by both variants so a status changed from a list row
  // behaves exactly as the board card does.
  const extraDialog = (
      <dialog
        ref={dialogRef}
        onClose={() => {
          setPendingTo(null);
          setError(null);
        }}
        {...closeOnBackdrop}
        className="glass fixed top-1/2 left-1/2 m-0 w-[min(21rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl p-4 text-foreground"
      >
        {(extraField || grading) && (
          <form
            method="dialog"
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              confirmDialog();
            }}
          >
            {grading && (
              <div className={extraField ? "mb-2" : ""}>
                <GradePicker
                  value={grade}
                  onChange={(g) => {
                    setGrade(g);
                    setError(null);
                  }}
                />
              </div>
            )}
            {extraField && (
              <>
            <p className="text-sm font-medium">{extraField.label}</p>
            <p className="text-xs text-muted">
              Required before moving this to {stageLabel(pendingTo!, workflow)}.
            </p>

            <FrameioOffer
              offer={offer}
              onCopy={(files) => {
                // the grade goes with the delivery: without it the files were
                // copied, then the move was refused for want of one
                if (grading && !grade) return setError("Pick a grade for this video.");
                const to = pendingTo!;
                setError(null);
                offer.copy(files, async (driveLink) => {
                  setInputValue(driveLink);
                  if (grading) onGrade?.(grade);
                  const reason = await commit(to, { driveLink, ...(grading ? { grade } : {}) });
                  if (reason && grading) onGrade?.(null);
                  return reason;
                });
              }}
            />
            {hasOffer && <p className="text-[12px] text-muted">Or, if you re-rendered it yourself:</p>}
            <input
              autoFocus={!hasOffer && !grading}
              disabled={copying}
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                setError(null);
              }}
              placeholder={extraField.placeholder}
              aria-invalid={!!error}
              className={`rounded-md border bg-surface-2 px-2 py-1 text-sm disabled:opacity-60 ${error ? "border-red-400/60" : "border-border"}`}
            />
              </>
            )}
            {error && (
              <p role="alert" className="text-xs text-red-300">
                {error}
              </p>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => dialogRef.current?.close()}
                className="btn btn-ghost"
              >
                {copying ? "Close" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={working || copying}
                className={`btn disabled:opacity-60 ${hasOffer ? "btn-ghost" : "btn-glow"}`}
              >
                Confirm
              </button>
            </div>
          </form>
        )}
        {!extraField && !grading && error && (
          <div role="alert" className="flex flex-col gap-2">
            <p className="text-sm font-medium">The status couldn&apos;t be changed</p>
            <p className="text-sm text-muted">{error}</p>
            <div className="mt-1 flex justify-end">
              <button type="button" onClick={() => dialogRef.current?.close()} className="btn btn-glow">
                OK
              </button>
            </div>
          </div>
        )}
      </dialog>
  );

  if (options.length === 0) {
    return variant === "pill" ? (
      <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[optimisticStatus]}`}>
        {stageLabel(optimisticStatus, workflow)}
      </span>
    ) : (
      <span className="block rounded-md border border-border bg-surface-2 px-3 py-2 text-center text-xs text-muted">
        {stageLabel(optimisticStatus, workflow)}
      </span>
    );
  }

  if (variant === "pill") {
    return (
      <div ref={menuRef} className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
        <button
          ref={triggerRef}
          aria-haspopup={copying ? "dialog" : "menu"}
          aria-expanded={open}
          type="button"
          onClick={toggle}
          title={copying ? "Copying to Drive" : stageMeaning(optimisticStatus, workflow)}
          className={`status-pop flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[optimisticStatus]}`}
        >
          {progress !== null ? (
            <Progress value={progress} className="w-24" />
          ) : (
            <>
              {stageLabel(optimisticStatus, workflow)}
              {working ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-label="Saving" /> : <ChevronDown size={11} />}
            </>
          )}
        </button>
        {open && position && (
          <div
            {...topLayer}
            style={{ top: position.top, bottom: position.bottom, left: position.left, width: position.width }}
            className="pop-in fixed z-50 rounded-xl popover p-1 shadow-lg"
          >
            {options.map((to) => (
              <button
                key={to}
                type="button"
                onClick={() => pick(to)}
                className="menu-item px-2.5 py-1.5 text-xs"
              >
                {stageLabel(to, workflow)}
              </button>
            ))}
          </div>
        )}
        {extraDialog}
      </div>
    );
  }

  // Once the client has signed off, "delivered" is the one action that
  // matters here — surface it as its own button instead of burying it in
  // the full status list (ops can still reach every other status below).
  const isFinalReady = optimisticStatus === "final_export_ready" && options.includes("delivered_and_uploaded") && !copying;
  const dropdownOptions = isFinalReady ? options.filter((o) => o !== "delivered_and_uploaded") : options;

  return (
    <div ref={menuRef} className="relative flex flex-col gap-1.5">
      {isFinalReady && (
        <button
          type="button"
          onClick={() => pick("delivered_and_uploaded")}
          className="btn btn-sm status-pop flex w-full min-w-0 items-center justify-center gap-1.5 border border-emerald-400/30 bg-emerald-400/15 text-center text-emerald-300"
        >
          <CheckCircle2 size={13} className="shrink-0" /> Mark delivered
        </button>
      )}
      <button
        ref={triggerRef}
          aria-haspopup={copying ? "dialog" : "menu"}
          aria-expanded={open}
        type="button"
        onClick={toggle}
        title={copying ? "Copying to Drive" : stageMeaning(optimisticStatus, workflow)}
        className="btn btn-sm btn-glow flex w-full min-w-0 items-center justify-between gap-1"
      >
        {progress !== null ? (
          <Progress value={progress} className="w-full" />
        ) : (
          <>
            <span className="truncate">{stageLabel(optimisticStatus, workflow)}</span>
            {working ? <Loader2 size={13} className="shrink-0 animate-spin motion-reduce:animate-none" aria-label="Saving" /> : <ChevronDown size={13} className="shrink-0" />}
          </>
        )}
      </button>
      {open && position && (
        <div
          {...topLayer}
          style={{ top: position.top, bottom: position.bottom, left: position.left, width: position.width }}
          className="pop-in fixed z-50 rounded-xl popover p-1 shadow-lg"
        >
          {dropdownOptions.map((to) => (
            <button
              key={to}
              type="button"
              onClick={() => pick(to)}
              className="menu-item px-2.5 py-1.5 text-xs"
            >
              {stageLabel(to, workflow)}
            </button>
          ))}
        </div>
      )}
      {extraDialog}
    </div>
  );
}
