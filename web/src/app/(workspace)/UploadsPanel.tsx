"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RotateCcw, TriangleAlert, X } from "lucide-react";
import { busyUploading, clearUploads, progressOf, retryUpload, useUploads, type UploadJob } from "./uploads";

// The files going up to Drive, in the corner (uploads.ts): each with how far
// it is, as Google Drive's own panel shows them. Above Nyra's button.
export function UploadsPanel() {
  const jobs = useUploads();
  const router = useRouter();
  // one approved: the page shows it delivered
  const doneCount = jobs.filter((j) => j.state === "done").length;
  const seen = useRef(0);
  useEffect(() => {
    if (doneCount > seen.current) router.refresh();
    seen.current = doneCount;
  }, [doneCount, router]);
  // leaving the site mid-upload stops it: the browser asks first
  const busy = jobs.some((j) => j.state === "uploading" || j.state === "approving");
  useEffect(() => {
    if (!busy) return;
    const hold = (e: BeforeUnloadEvent) => {
      if (busyUploading()) e.preventDefault();
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [busy]);

  if (!jobs.length) return null;
  const going = jobs.filter((j) => j.state === "uploading" || j.state === "approving").reduce((n, j) => n + j.files.length, 0);
  return (
    <section aria-label="Uploads" className="popover pop-in fixed right-5 bottom-20 z-40 w-[min(20rem,calc(100vw-2.5rem))] overflow-hidden rounded-2xl shadow-xl">
      <header className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-sm font-medium">
        {going ? `Uploading ${going === 1 ? "1 file" : `${going} files`}` : "Uploads"}
        {!going && (
          <button type="button" onClick={clearUploads} aria-label="Close" title="Close" className="ml-auto grid size-6 place-items-center rounded-md text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
            <X size={14} />
          </button>
        )}
      </header>
      <ul className="flex max-h-72 flex-col overflow-y-auto">
        {jobs.map((j) => (
          <JobRow key={j.id} job={j} />
        ))}
      </ul>
    </section>
  );
}

function JobRow({ job }: { job: UploadJob }) {
  const p = progressOf(job);
  const at = job.files.findIndex((f) => f.done < 1);
  const status =
    job.state === "uploading"
      ? `${job.files.length > 1 ? `${Math.max(at, 0) + 1} of ${job.files.length} · ` : ""}${Math.round(p * 100)}%`
      : job.state === "approving"
        ? "Approving…"
        : job.state === "done"
          ? "Approved"
          : job.why;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
        {job.state === "done" ? (
          <Check size={15} className="text-emerald-400" />
        ) : job.state === "failed" ? (
          <TriangleAlert size={15} className="text-red-300" />
        ) : (
          <Loader2 size={15} className="animate-spin text-accent motion-reduce:animate-none" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px]" title={job.name}>
          {job.name}
        </p>
        {(job.state === "uploading" || job.state === "approving") && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.08]">
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.round((job.state === "approving" ? 1 : p) * 100)}%` }} />
          </div>
        )}
        <p className={`mt-1 text-xs break-words ${job.state === "failed" ? "text-red-300" : "text-muted"} tabular-nums`}>{status}</p>
      </div>
      {job.state === "failed" && (
        <button type="button" onClick={() => retryUpload(job.id)} aria-label="Try again" title="Try again" className="grid size-6 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
          <RotateCcw size={13} />
        </button>
      )}
    </li>
  );
}
