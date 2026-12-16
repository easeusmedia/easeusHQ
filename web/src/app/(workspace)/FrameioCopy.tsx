"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Copy, Loader2, X } from "lucide-react";
import { frameioFilesFor, type DeliverableFile, type FileRef } from "./actions";
import { Checkbox } from "./Checkbox";
import { Progress } from "./Progress";

// Copies going on, by what they deliver ("task:<id>", "file:<id>"), kept
// here rather than in the prompt: the prompt stays open showing how far,
// can be closed and opened again from the card's bar (Abhishek, 7 Dec 2026),
// and a card shown again (the list view, coming back to the page) still
// knows. Gone once delivered; a failed one stays to say why. Cancelled
// (Abhishek, 8 Dec 2026), the copy stops where it is: Drive keeps nothing of
// a file that didn't finish, and the prompt offers it again.
type CopyJob = { files: DeliverableFile[]; at: number; done: number[]; state: "copying" | "delivering" | "failed" | "cancelled"; why?: string; stop: AbortController };
const jobs = new Map<string, CopyJob>();
const listeners = new Set<() => void>();
const keyOf = (work: FileRef) => ("task" in work ? `task:${work.task}` : `file:${work.file}`);
const going = (j?: CopyJob) => j?.state === "copying" || j?.state === "delivering";
const running = () => [...jobs.values()].some(going);

// leaving the site mid-copy stops it: the browser asks first
function hold(e: BeforeUnloadEvent) {
  if (running()) e.preventDefault();
}

function changed() {
  if (running()) window.addEventListener("beforeunload", hold);
  else window.removeEventListener("beforeunload", hold);
  for (const fn of listeners) fn();
}

function set(key: string, change: Partial<CopyJob> | ((j: CopyJob) => Partial<CopyJob>) | null) {
  const was = jobs.get(key);
  if (change === null) jobs.delete(key);
  else if (was) jobs.set(key, { ...was, ...(typeof change === "function" ? change(was) : change) });
  changed();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// how far, 0 to 1, by size (each file the same when Frame.io doesn't say)
const progressOf = (j: CopyJob) => {
  const total = j.files.reduce((n, f) => n + (f.size ?? 0), 0);
  return total ? j.files.reduce((n, f, i) => n + (f.size ?? 0) * j.done[i], 0) / total : j.done.reduce((a, b) => a + b, 0) / j.files.length;
};

// One file across, through api/drive-copy, which says how far as it goes.
async function copyOne(work: FileRef, fileId: string, onProgress: (done: number) => void, signal: AbortSignal): Promise<{ url?: string; folder?: string; error?: string }> {
  const res = await fetch("/api/drive-copy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: work, fileId }), signal });
  if (!res.ok || !res.body) return { error: "The copy couldn't start. Try again." };
  const lines = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let answer: { url?: string; folder?: string; error?: string } = { error: "The copy didn't finish. Try again." };
  let rest = "";
  for (;;) {
    const { value, done } = await lines.read();
    if (done) break;
    const parts = (rest + value).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) {
      const line = JSON.parse(part) as { n?: number; of?: number; url?: string; folder?: string; error?: string };
      if (typeof line.n === "number") onProgress(line.of ? line.n / line.of : 0);
      else answer = line;
    }
  }
  return answer;
}

// Copying what's on Frame.io to Drive as the delivery: the same in the
// stage prompt (StatusSelect) and a project file's Approve (ApproveFile).
// when.done: delivered; when.failed: a copy or its delivery didn't go
// through (also when a card comes back to one that failed while it was away).
export function useFrameioCopy(work: FileRef, when: { done?: () => void; failed?: () => void } = {}) {
  const key = keyOf(work);
  // what Frame.io has for it, once the prompt asks
  const [found, setFound] = useState<{
    state: "idle" | "loading" | "ready" | "unavailable";
    files?: DeliverableFile[];
    // which of several files to deliver, by id
    picked?: string[];
    why?: string;
    // a trailer's other format, not found on Frame.io
    missing?: string;
  }>({ state: "idle" });
  const job = useSyncExternalStore(
    subscribe,
    () => jobs.get(key),
    () => undefined,
  );
  const busy = going(job);

  // tell the card when its copy ends, however it ends
  const handlers = useRef(when);
  useEffect(() => {
    handlers.current = when;
  });
  const before = useRef<CopyJob | undefined>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = job;
    if (job?.state === "failed" && was?.state !== "failed") handlers.current.failed?.();
    else if (!job && was?.state === "delivering") handlers.current.done?.();
  }, [job]);

  // Offered only on delivery, and only when there's a review link to copy
  // from. Loaded when the prompt opens rather than up front — it's a round
  // trip to Frame.io, and most status changes aren't deliveries.
  async function offer() {
    setFound({ state: "loading" });
    const res: Awaited<ReturnType<typeof frameioFilesFor>> = await frameioFilesFor(work).catch(() => ({ error: "Couldn't reach Frame.io." }));
    if (res.error || !res.files?.length) return setFound({ state: "unavailable", why: res.error ?? "Nothing in that share." });
    setFound({ state: "ready", files: res.files, picked: res.files.filter((f) => f.picked).map((f) => f.id), missing: res.missing });
  }

  // as the prompt opens: nothing yet, or what Frame.io has. One under way
  // shows itself instead; one that failed is let go, to start afresh.
  function open(hasReview: boolean) {
    if (busy) return;
    if (job) set(key, null);
    setFound({ state: "idle" });
    if (hasReview) offer();
  }

  // One press does the whole delivery: copy every file picked across, then
  // deliver with the link that came back. Splitting it into "copy" and
  // then "confirm" made the person do the app's filing for it. It's only
  // delivered once they're all in Drive: a share holding a trailer and its
  // vertical format used to deliver on whichever was pressed, and the other
  // never went (Abhishek, 1 Dec 2026). deliver: why it failed, or null.
  // It carries on whether the prompt or the card is still there.
  async function copy(files: DeliverableFile[], deliver: (driveLink: string) => Promise<string | null>) {
    // what's going on now, not at the last render: a double press starts one
    if (!files.length || going(jobs.get(key))) return;
    const stop = new AbortController();
    jobs.set(key, { files, at: 0, done: files.map(() => 0), state: "copying", stop });
    changed();
    const failed = (why: string) => set(key, { state: "failed", why });
    const urls: string[] = [];
    let folder: string | undefined;
    for (const [i, file] of files.entries()) {
      set(key, { at: i });
      const res = await copyOne(work, file.id, (d) => set(key, (j) => ({ done: j.done.map((x, k) => (k === i ? d : x)) })), stop.signal).catch(() => ({ error: "The copy didn't finish. Try again.", url: undefined }));
      if (stop.signal.aborted) return set(key, { state: "cancelled" });
      if (res.error || !res.url) return failed(`${files.length > 1 ? `${file.name}: ` : ""}${res.error ?? "No link came back."}`);
      urls.push(res.url);
      folder = ("folder" in res && res.folder) || folder;
      set(key, (j) => ({ done: j.done.map((x, k) => (k === i ? 1 : x)) }));
    }
    // several (a trailer and its vertical): the folder they're in, so the
    // client's project file opens both (Abhishek, 16 Dec 2026); one: its own link
    const driveLink = files.length > 1 && folder ? `https://drive.google.com/drive/folders/${folder}` : urls[Math.max(0, files.findIndex((f) => !f.vertical))];
    set(key, { state: "delivering" });
    const reason = await deliver(driveLink).catch(() => "It couldn't be delivered. Try again.");
    if (reason) return failed(reason);
    set(key, null);
  }

  // stops the copy; not once it's being delivered
  const cancel = () => job?.state === "copying" && job.stop.abort();

  const pickFile = (id: string, on: boolean) => !busy && setFound((f) => ({ ...f, picked: on ? [...(f.picked ?? []), id] : f.picked?.filter((x) => x !== id) }));

  // what the prompt shows: what Frame.io has, or the copy under way (or
  // failed), with the files it took when the prompt has none of its own
  const fio = job
    ? {
        ...found,
        state: job.state === "failed" || job.state === "cancelled" ? ("ready" as const) : job.state,
        files: found.files ?? job.files,
        picked: found.files ? found.picked : job.files.map((f) => f.id),
        step: job.files.length > 1 ? `${job.at + 1} of ${job.files.length}` : undefined,
        why: job.why,
      }
    : found;

  return {
    fio,
    open,
    copy,
    cancel,
    pickFile,
    // whether Frame.io is offering to do this delivery for them
    hasOffer: fio.state !== "idle" && fio.state !== "unavailable" && !!fio.files?.length,
    busy,
    // how far the copy is, 0 to 1 (1 while it's being delivered)
    progress: job && busy ? (job.state === "delivering" ? 1 : progressOf(job)) : null,
    delivering: job?.state === "delivering",
  };
}

// What Frame.io already has, offered as the whole answer: one press copies
// it (every file ticked, when there are several) and delivers. The team
// often re-renders at full quality instead of shipping what's on Frame.io, so
// it stays an offer — the size on screen is what gives away a low-quality
// proxy — and adding a link by hand is always right there underneath.
export function FrameioOffer({ offer, onCopy, disabled = false }: { offer: ReturnType<typeof useFrameioCopy>; onCopy: (files: DeliverableFile[]) => void; disabled?: boolean }) {
  const { fio, hasOffer, pickFile } = offer;
  const several = (fio.files?.length ?? 0) > 1;
  const chosen = (fio.files ?? []).filter((f) => !several || fio.picked?.includes(f.id));
  return (
    <>
      {fio.state === "loading" && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Loader2 size={13} className="shrink-0 animate-spin motion-reduce:animate-none" /> Looking on Frame.io…
        </p>
      )}
      {/* why Frame.io has nothing to offer, so a broken connection isn't silent */}
      {fio.state === "unavailable" && fio.why && <p className="text-xs text-muted">Frame.io: {fio.why}</p>}
      {hasOffer && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2/60 p-2.5">
          {fio.files?.map((f) => {
            const about = (
              <div className="min-w-0 break-words">
                <p className="text-xs leading-snug">
                  <span className="font-medium">{f.name}</span>
                  <span className="text-muted">{f.size ? ` · ${(f.size / 1048576).toFixed(0)}MB` : ""}</span>
                </p>
                <p className="mt-0.5 text-[12px] leading-snug text-muted">
                  {f.ready ? f.destination : "Frame.io is still processing this one."}
                </p>
                {f.elsewhere && <p className="mt-0.5 text-[12px] leading-snug text-red-300">This video is already in Drive as {f.elsewhere}.</p>}
              </div>
            );
            return several ? (
              <label key={f.id} className="flex cursor-pointer items-start gap-2">
                <Checkbox checked={!!fio.picked?.includes(f.id)} onChange={(on) => pickFile(f.id, on)} label={f.name} size={15} />
                {about}
              </label>
            ) : (
              <div key={f.id}>{about}</div>
            );
          })}
          {"missing" in fio && fio.missing && <p className="text-[12px] leading-snug text-amber-300">No {fio.missing} version of this trailer is in its Frame.io folder.</p>}
          {offer.progress !== null ? (
            <div className="flex min-h-8 items-center gap-1.5">
              <Progress value={offer.progress} label={offer.delivering ? "Delivering…" : `Copying ${"step" in fio && fio.step ? `${fio.step} ` : ""}to Drive`} className="flex-1 text-xs" />
              {!offer.delivering && (
                <button type="button" onClick={offer.cancel} aria-label="Cancel copy" title="Cancel copy" className="grid size-6 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
                  <X size={14} />
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onCopy(chosen)}
              disabled={disabled || fio.state !== "ready" || !chosen.length || chosen.some((f) => !f.ready)}
              className="btn btn-sm btn-glow w-full disabled:opacity-60"
            >
              <Copy size={12} />
              {`Copy ${chosen.length > 1 ? `${chosen.length} files ` : ""}to Drive and deliver`}
            </button>
          )}
          {fio.why && <p className="text-[12px] text-red-300">{fio.why}</p>}
        </div>
      )}
    </>
  );
}
