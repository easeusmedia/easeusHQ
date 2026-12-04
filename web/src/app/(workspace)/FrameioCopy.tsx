"use client";

import { useRef, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { copyFrameioFileToDrive, frameioFilesFor, type DeliverableFile, type FileRef } from "./actions";
import { Checkbox } from "./Checkbox";

// Copying what's on Frame.io to Drive as the delivery: the same in the
// stage prompt (StatusSelect) and a project file's Approve (ApproveFile).
export function useFrameioCopy(work: FileRef) {
  // what Frame.io has for it, once the prompt asks
  const [fio, setFio] = useState<{
    state: "idle" | "loading" | "ready" | "copying" | "copied" | "unavailable";
    files?: DeliverableFile[];
    // which of several files to deliver, by id
    picked?: string[];
    // which of them is being copied ("1 of 2")
    step?: string;
    why?: string;
  }>({ state: "idle" });
  // a copy carries on if the prompt is closed; opening it again shows that
  // one rather than offering to start a second
  const copying = useRef(false);

  // Offered only on delivery, and only when there's a review link to copy
  // from. Loaded when the prompt opens rather than up front — it's a round
  // trip to Frame.io, and most status changes aren't deliveries.
  async function offer() {
    setFio({ state: "loading" });
    const res: Awaited<ReturnType<typeof frameioFilesFor>> = await frameioFilesFor(work).catch(() => ({ error: "Couldn't reach Frame.io." }));
    if (res.error || !res.files?.length) return setFio({ state: "unavailable", why: res.error ?? "Nothing in that share." });
    setFio({ state: "ready", files: res.files, picked: res.files.filter((f) => f.picked).map((f) => f.id) });
  }

  // as the prompt opens: nothing yet, or what Frame.io has
  function open(hasReview: boolean) {
    if (copying.current) return;
    setFio({ state: "idle" });
    if (hasReview) offer();
  }

  // One press does the whole delivery: copy every file picked across, then
  // deliver with the link that came back. Splitting it into "copy" and
  // then "confirm" made the person do the app's filing for it. It's only
  // delivered once they're all in Drive: a share holding a trailer and its
  // vertical format used to deliver on whichever was pressed, and the other
  // never went (Abhishek, 1 Dec 2026). deliver: why it failed, or null.
  // Resolves true once delivered, false if it wasn't (the reason is shown in the offer).
  async function copy(files: DeliverableFile[], deliver: (driveLink: string) => Promise<string | null>): Promise<boolean> {
    if (!files.length || copying.current) return false;
    copying.current = true;
    const failed = (why: string) => {
      copying.current = false;
      setFio((f) => ({ ...f, state: "ready", why }));
      return false;
    };
    const urls: string[] = [];
    for (const [i, file] of files.entries()) {
      setFio((f) => ({ ...f, state: "copying", step: files.length > 1 ? `${i + 1} of ${files.length}` : undefined, why: undefined }));
      const res: Awaited<ReturnType<typeof copyFrameioFileToDrive>> = await copyFrameioFileToDrive(work, file.id).catch(() => ({ error: "The copy didn't finish. Try again." }));
      if (res.error || !res.url) return failed(`${files.length > 1 ? `${file.name}: ` : ""}${res.error ?? "No link came back."}`);
      urls.push(res.url);
    }
    // the delivery carries the horizontal one's link, when there is one
    const driveLink = urls[Math.max(0, files.findIndex((f) => !f.vertical))];
    setFio((f) => ({ ...f, state: "copied" }));
    const reason = await deliver(driveLink);
    if (reason) return failed(reason);
    copying.current = false;
    return true;
  }

  const pickFile = (id: string, on: boolean) =>
    !copying.current && setFio((f) => ({ ...f, why: undefined, picked: on ? [...(f.picked ?? []), id] : f.picked?.filter((x) => x !== id) }));

  return {
    fio,
    open,
    copy,
    pickFile,
    // whether Frame.io is offering to do this delivery for them
    hasOffer: fio.state !== "idle" && fio.state !== "unavailable" && !!fio.files?.length,
    busy: fio.state === "copying" || fio.state === "copied",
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
          <button
            type="button"
            onClick={() => onCopy(chosen)}
            disabled={disabled || fio.state !== "ready" || !chosen.length || chosen.some((f) => !f.ready)}
            className="btn btn-sm btn-glow w-full disabled:opacity-60"
          >
            {fio.state === "copying" || fio.state === "copied" ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Copy size={12} />}
            {fio.state === "copying"
              ? `Copying ${fio.step ? `${fio.step} ` : ""}to Drive…`
              : fio.state === "copied"
                ? "Delivering…"
                : `Copy ${chosen.length > 1 ? `${chosen.length} files ` : ""}to Drive and deliver`}
          </button>
          {fio.why && <p className="text-[12px] text-red-300">{fio.why}</p>}
        </div>
      )}
    </>
  );
}
