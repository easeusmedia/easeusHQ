"use client";

import { useSyncExternalStore } from "react";
import { putToDrive } from "../putToDrive";
import { approveFile, startFileUpload } from "./actions";

// Files sent to Drive as a project file is approved (ApproveFile), carried
// on here rather than in its dialog (Abhishek, 7 Dec 2026): the dialog closes
// at once, the panel in the corner (UploadsPanel) shows each one going up,
// as Google Drive's does, and moving to another page doesn't stop them.

export type UploadJob = {
  id: string;
  // the project file it delivers, and its name
  fileId: string;
  name: string;
  files: { name: string; size: number; done: number }[];
  state: "uploading" | "approving" | "done" | "failed";
  why?: string;
};

type Run = { job: UploadJob; files: File[]; grade?: string; sent: Map<File, string>; folder?: string };
const runs = new Map<string, Run>();
let jobs: UploadJob[] = [];
const listeners = new Set<() => void>();

function set(id: string, change: Partial<UploadJob> | ((j: UploadJob) => Partial<UploadJob>)) {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...(typeof change === "function" ? change(j) : change) } : j));
  const run = runs.get(id);
  if (run) run.job = jobs.find((j) => j.id === id)!;
  for (const fn of listeners) fn();
}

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

async function run(id: string) {
  const r = runs.get(id);
  if (!r) return;
  set(id, { state: "uploading", why: undefined });
  try {
    for (const [i, file] of r.files.entries()) {
      // already in Drive from a try before: never sent twice
      if (r.sent.has(file)) continue;
      const shape = await shapeOf(file);
      const at = await startFileUpload({ file: r.job.fileId }, { name: file.name, type: file.type, size: file.size, ...shape });
      if (at.error || !at.url) throw new Error(at.error ?? "The upload couldn't start.");
      r.folder = at.folder ?? r.folder;
      const driveId = await putToDrive(at.url, file, (f) => set(id, (j) => ({ files: j.files.map((x, k) => (k === i ? { ...x, done: f } : x)) }))).catch(() => {
        throw new Error(`"${file.name}" didn't upload.`);
      });
      if (!driveId) throw new Error("It's in Drive, but its link didn't come back. Approve it with the link instead.");
      r.sent.set(file, `https://drive.google.com/file/d/${driveId}/view`);
      set(id, (j) => ({ files: j.files.map((x, k) => (k === i ? { ...x, done: 1 } : x)) }));
    }
    // several files: the folder they're in, so every one is a click away
    // (Abhishek, 7 Dec 2026: three thumbnails linked only the first)
    const link = r.files.length > 1 && r.folder ? `https://drive.google.com/drive/folders/${r.folder}` : r.sent.get(r.files[0])!;
    set(id, { state: "approving" });
    const res = await approveFile(r.job.fileId, { driveLink: link, grade: r.grade }).catch(() => ({ error: "It couldn't be approved." }));
    if (res.error) throw new Error(res.error);
    set(id, { state: "done" });
    runs.delete(id);
  } catch (err) {
    set(id, { state: "failed", why: err instanceof Error ? err.message : "The upload didn't finish." });
  }
}

export function uploadAndApprove(fileId: string, name: string, files: File[], grade?: string) {
  const id = crypto.randomUUID();
  const job: UploadJob = { id, fileId, name, files: files.map((f) => ({ name: f.name, size: f.size, done: 0 })), state: "uploading" };
  jobs = [...jobs, job];
  runs.set(id, { job, files, grade, sent: new Map() });
  run(id);
}

export const retryUpload = (id: string) => run(id);

// the finished ones off the panel (the failed ones too: they can be approved again from their row)
export function clearUploads() {
  for (const j of jobs) if (j.state === "done" || j.state === "failed") runs.delete(j.id);
  jobs = jobs.filter((j) => j.state === "uploading" || j.state === "approving");
  for (const fn of listeners) fn();
}

export const busyUploading = () => jobs.some((j) => j.state === "uploading" || j.state === "approving");

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const current = () => jobs;
const none: UploadJob[] = [];

export const useUploads = () => useSyncExternalStore(subscribe, current, () => none);

// how far a job is, 0 to 1, by bytes
export const progressOf = (j: UploadJob) => {
  const total = j.files.reduce((n, f) => n + f.size, 0);
  return total ? j.files.reduce((n, f) => n + f.size * f.done, 0) / total : 0;
};
