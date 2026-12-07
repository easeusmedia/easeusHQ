"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Upload, X } from "lucide-react";
import { approveFile } from "../actions";
import { progressOf, uploadAndApprove, useUploads } from "../uploads";
import { closeOnBackdrop } from "../dialog";
import { FrameioOffer, useFrameioCopy } from "../FrameioCopy";
import { GradePicker } from "../GradePicker";
import { Progress } from "../Progress";
import { pickLink } from "@/lib/links";

// ready: its final link is already on its task; review: there's a Frame.io
// link to copy from; grade: approving it is its first review
export type Approval = { ready: boolean; review: boolean; grade: boolean };

// Approve on a project's file (Abhishek, 1 Dec 2026): it's delivered with the
// final link its task has, in one press; else with what's copied from
// Frame.io as on the Production board, a file added here (dropped, pasted or
// chosen, and sent to its folder in Drive), or a link.
export function ApproveFile({ fileId, name, ready, review, grade: needsGrade }: { fileId: string; name: string } & Approval) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // a copy from Frame.io shows how far in the dialog, and on the row when
  // it's closed; one that fails brings the dialog back saying why
  const offer = useFrameioCopy({ file: fileId }, { failed: () => !dialog.current?.open && button.current?.getClientRects().length && dialog.current?.showModal() });
  const [grade, setGrade] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  // what's happening, in words, while it is
  const [doing, setDoing] = useState<string | null>(null);
  const working = useRef(false);
  // its files going up to Drive, in the corner panel (uploads.ts)
  const job = useUploads().find((j) => j.fileId === fileId && (j.state === "uploading" || j.state === "approving"));
  const busy = !!doing || offer.busy;

  // why it couldn't be, or null
  async function approve(driveLink?: string): Promise<string | null> {
    const res = await approveFile(fileId, { driveLink, grade: grade || undefined }).catch(() => ({ error: "It couldn't be approved. Try again." }));
    if (res.error) return res.error;
    dialog.current?.close();
    router.refresh();
    return null;
  }

  async function start() {
    // its files are going up: the panel in the corner shows them
    if (job) return;
    // one still under way carries on; this shows it
    if (busy) return !dialog.current?.open && dialog.current?.showModal();
    setError(null);
    if (ready && !needsGrade) {
      setDoing("Approving…");
      const reason = await approve();
      setDoing(null);
      if (!reason) return;
      setError(reason);
    } else {
      setGrade("");
      setFiles([]);
      setLink("");
      offer.open(review && !ready);
    }
    dialog.current?.showModal();
  }

  function add(list: FileList | null | undefined) {
    const more = [...(list ?? [])];
    if (busy || !more.length) return;
    setError(null);
    setFiles((had) => [...had, ...more]);
  }

  async function submit() {
    if (busy || working.current) return;
    const typed = pickLink(link);
    if (needsGrade && !grade) return setError("Pick a grade first.");
    if (!files.length && link.trim() && !typed) return setError("That isn't a link. Paste the full final or Drive link.");
    if (!files.length && !typed && !ready) return setError("Add the file, or its final or Drive link.");
    setError(null);
    // files: they go up behind a closed dialog, the corner panel showing
    // how far (Abhishek, 7 Dec 2026), and it's approved once they're in
    if (files.length) {
      uploadAndApprove(fileId, name, files, grade || undefined);
      setFiles([]);
      return dialog.current?.close();
    }
    working.current = true;
    setDoing("Approving…");
    setError(await approve(typed ?? undefined));
    setDoing(null);
    working.current = false;
  }

  return (
    <>
      {/* going up: how far, in the Approve column's room (Abhishek, 7 Dec 2026) */}
      <button
        ref={button}
        type="button"
        onClick={start}
        aria-label={`Approve ${name}`}
        title={job?.state === "uploading" ? "Uploading to Drive" : offer.busy ? "Copying to Drive" : undefined}
        className="btn btn-sm btn-add relative z-10 flex items-center gap-1.5 whitespace-nowrap"
      >
        {job?.state === "uploading" ? (
          <Progress value={progressOf(job)} className="w-20" />
        ) : offer.progress !== null && !offer.delivering ? (
          <Progress value={offer.progress} className="w-20" />
        ) : (
          <>
            {job || busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" /> : <Check size={13} />}
            {job || busy ? "Approving…" : "Approve"}
          </>
        )}
      </button>

      <dialog
        ref={dialog}
        {...closeOnBackdrop}
        onPaste={(e) => {
          // a copied file or picture; pasted text is the link's
          if (!e.clipboardData.files.length) return;
          e.preventDefault();
          add(e.clipboardData.files);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          add(e.dataTransfer.files);
        }}
        className="glass fixed top-1/2 left-1/2 m-0 max-h-[calc(100dvh-2rem)] w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl p-4 text-foreground"
      >
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <p className="truncate text-sm font-medium" title={name}>
            {name}
          </p>
          {needsGrade && (
            <GradePicker
              value={grade}
              onChange={(g) => {
                setGrade(g);
                setError(null);
              }}
            />
          )}
          {!ready && (
            <>
              <FrameioOffer
                offer={offer}
                disabled={!!doing}
                onCopy={(chosen) => {
                  if (needsGrade && !grade) return setError("Pick a grade first.");
                  setError(null);
                  offer.copy(chosen, approve);
                }}
              />
              <button
                type="button"
                onClick={() => chooser.current?.click()}
                disabled={busy}
                className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-4 text-xs text-muted transition-colors hover:border-white/25 hover:text-foreground disabled:opacity-60"
              >
                <Upload size={14} className="shrink-0" /> Drop, paste or choose files
              </button>
              <input
                ref={chooser}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  add(e.target.files);
                  // so the same file can be chosen again
                  e.target.value = "";
                }}
              />
              {files.map((f, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="shrink-0 text-muted tabular-nums">{(f.size / 1048576).toFixed(1)}MB</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setFiles((had) => had.filter((x) => x !== f))}
                    aria-label={`Remove ${f.name}`}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:text-foreground disabled:opacity-50"
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              {!files.length && (
                <div aria-hidden className="flex items-center gap-2 text-[11px] text-muted">
                  <span className="h-px flex-1 bg-border" />
                  or
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {!files.length && (
                <input
                  value={link}
                  onChange={(e) => {
                    setLink(e.target.value);
                    setError(null);
                  }}
                  disabled={busy}
                  placeholder="Paste the final or Drive link"
                  aria-label="Final or Drive link"
                  aria-invalid={!!error}
                  className={`rounded-md border bg-surface-2 px-2 py-1.5 text-sm disabled:opacity-60 ${error ? "border-red-400/60" : "border-border"}`}
                />
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-xs break-words text-red-300">
              {error}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-2">
            <button type="button" onClick={() => dialog.current?.close()} disabled={!!doing} className="btn btn-ghost disabled:opacity-60">
              {offer.busy ? "Close" : "Cancel"}
            </button>
            <button type="submit" disabled={busy} className={`btn tabular-nums disabled:opacity-60 ${offer.hasOffer && !files.length ? "btn-ghost" : "btn-glow"}`}>
              {doing ?? "Approve"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
