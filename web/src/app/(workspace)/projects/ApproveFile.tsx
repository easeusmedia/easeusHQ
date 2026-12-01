"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Upload, X } from "lucide-react";
import { putToDrive } from "../../putToDrive";
import { approveFile, startFileUpload } from "../actions";
import { closeOnBackdrop } from "../dialog";
import { FrameioOffer, useFrameioCopy } from "../FrameioCopy";
import { GradePicker } from "../GradePicker";
import { pickLink } from "@/lib/links";

// ready: its final link is already on its task; review: there's a Frame.io
// link to copy from; grade: approving it is its first review
export type Approval = { ready: boolean; review: boolean; grade: boolean };

// a video's shape, so a vertical one is named as one in Drive (nothing for
// anything else, or one this browser can't read)
const shapeOf = (file: File) =>
  new Promise<{ width?: number; height?: number }>((resolve) => {
    if (!file.type.startsWith("video/")) return resolve({});
    const src = URL.createObjectURL(file);
    const video = document.createElement("video");
    const done = (shape: { width?: number; height?: number }) => {
      clearTimeout(slow);
      URL.revokeObjectURL(src);
      resolve(shape);
    };
    const slow = setTimeout(() => done({}), 5000);
    video.preload = "metadata";
    video.onloadedmetadata = () => done({ width: video.videoWidth, height: video.videoHeight });
    video.onerror = () => done({});
    video.src = src;
  });

// Approve on a project's file (Abhishek, 1 Dec 2026): it's delivered with the
// final link its task has, in one press; else with what's copied from
// Frame.io as on the Production board, a file added here (dropped, pasted or
// chosen, and sent to its folder in Drive), or a link.
export function ApproveFile({ fileId, name, ready, review, grade: needsGrade }: { fileId: string; name: string } & Approval) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const offer = useFrameioCopy({ file: fileId });
  const [grade, setGrade] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  // what's happening, in words, while it is
  const [doing, setDoing] = useState<string | null>(null);
  const working = useRef(false);
  // what's already in Drive, so trying again never sends a file twice
  const sent = useRef(new Map<File, { url: string; vertical: boolean }>());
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
    // one still under way carries on; this shows it
    if (busy) return dialog.current?.showModal();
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

  async function upload(): Promise<string> {
    for (const [i, file] of files.entries()) {
      if (sent.current.has(file)) continue;
      const step = files.length > 1 ? ` ${i + 1} of ${files.length}` : "";
      setDoing(`Uploading${step}…`);
      const shape = await shapeOf(file);
      const at = await startFileUpload({ file: fileId }, { name: file.name, type: file.type, size: file.size, ...shape });
      if (at.error || !at.url) throw new Error(at.error ?? "The upload couldn't start.");
      const id = await putToDrive(at.url, file, (f) => setDoing(`Uploading${step}… ${Math.round(f * 100)}%`)).catch(() => {
        throw new Error(`"${file.name}" didn't upload. Try again.`);
      });
      if (!id) throw new Error("It's in Drive, but its link didn't come back. Paste the link instead.");
      sent.current.set(file, { url: `https://drive.google.com/file/d/${id}/view`, vertical: (shape.height ?? 0) > (shape.width ?? 0) });
    }
    // the delivery carries the horizontal one's link, when there is one
    const all = files.map((f) => sent.current.get(f)!);
    return (all.find((f) => !f.vertical) ?? all[0]).url;
  }

  async function submit() {
    if (busy || working.current) return;
    const typed = pickLink(link);
    if (needsGrade && !grade) return setError("Pick a grade first.");
    if (!files.length && link.trim() && !typed) return setError("That isn't a link. Paste the full final or Drive link.");
    if (!files.length && !typed && !ready) return setError("Add the file, or its final or Drive link.");
    working.current = true;
    setError(null);
    try {
      const driveLink = files.length ? await upload() : (typed ?? undefined);
      setDoing("Approving…");
      setError(await approve(driveLink));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The upload didn't finish. Try again.");
    }
    setDoing(null);
    working.current = false;
  }

  return (
    <>
      <button type="button" onClick={start} aria-label={`Approve ${name}`} className="btn btn-sm btn-add relative z-10 flex items-center gap-1.5 whitespace-nowrap">
        <Check size={13} /> {busy ? "Approving…" : "Approve"}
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
                <input
                  value={link}
                  onChange={(e) => {
                    setLink(e.target.value);
                    setError(null);
                  }}
                  disabled={busy}
                  placeholder="Final or Drive link"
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
            <button type="button" onClick={() => dialog.current?.close()} disabled={busy} className="btn btn-ghost disabled:opacity-60">
              Cancel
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
