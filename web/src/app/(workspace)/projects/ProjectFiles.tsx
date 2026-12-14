"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, AudioLines, CalendarCheck, Check, File as FileIcon, FileText, Film, History, Image as ImageIcon, Pencil, PenLine, Plus, Trash2, X } from "lucide-react";
import { TYPE_ORDER, typeNamed } from "@/lib/deliverableTypes";
import { Dropdown } from "../Dropdown";
import { addProjectAsset, updateProjectAsset, deleteProjectAsset } from "../clients/actions";
import { createWorkTag } from "../team/actions";
import { AddInline } from "../EditableName";
import { DatePicker } from "../DatePicker";
import { ConfirmButton } from "../ConfirmButton";
import { formatDate } from "../TaskCard";
import { TaskTagChip } from "../TaskTagPicker";
import { TaskDialog } from "../team-work/PersonWork";
import { openFileTask } from "../team-work/actions";
import { ApproveFile, type Approval } from "./ApproveFile";
import type { Overview, WorkCard } from "../team-work/data";

type Tag = { id: string; name: string };
// dueDate: yyyy-mm-dd, when it's due to the client. task: the task that
// fills it (lib/deliverableLink), delivered or not
export type ProjectAssetData = {
  id: string;
  name: string;
  contentType: string;
  link: string | null;
  tags?: Tag[];
  dueDate?: string | null;
  // when its first draft goes to the client, for the clients who approve one
  draftDate?: string | null;
  // there once its final link is in; on: the day that was (yyyy-mm-dd, null
  // for one delivered before the day was kept)
  delivered?: { on: string | null } | null;
  // until its final link is in, how it can be approved; our side only
  approve?: Approval | null;
  // stage: where the task that fills it is now; review: the link it was
  // handed in with, which the row opens until the final file is in; original: the name it was
  // made with in production; by: who it's with; deliveredOn: yyyy-mm-dd.
  // Our side only: the client's page passes none of it.
  task?: { id: string; title: string; delivered: boolean; stage?: string; review?: string | null; original?: string | null; by?: string | null; deliveredOn?: string | null } | null;
};

const TYPE_OPTIONS = TYPE_ORDER.map((t) => ({ value: t, label: t === "Misc." ? "Other" : t }));
const field = "w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground";

// Everything a Notion import produced is editable here: the name, which
// deliverable type it files under, and the link itself. Several of the
// imported rows are wrong (wrong link, wrong bucket, a placeholder that
// never got filled), and there was previously no way to fix any of it
// short of editing the database by hand.
// A task that's been delivered, as the file it produced, and when it was
// delivered
export type DeliveredFile = { id: string; title: string; link: string | null; at: string; tags?: Tag[] };

// A file's type when it has no tag yet, in the same words the tags use —
// the Notion import spelled the types a dozen ways ("Reels", "TRAILER"…).
function typeKind(type: string) {
  const t = type.toLowerCase();
  if (t.includes("long")) return "Long-form";
  if (t.includes("trailer")) return "Trailer";
  if (t.includes("bonus")) return "Bonus reel";
  if (t.includes("reel")) return "Reel";
  if (t.includes("thumb")) return "Thumbnail";
  if (t.includes("carousel")) return "Carousel";
  if (t.includes("audio")) return "Audio";
  if (t.includes("copy")) return "Copy";
  if (t === "misc.") return "Other";
  return type;
}

// what the file is, at a glance
function iconFor(type: string, name: string) {
  if (/thumb/i.test(type) || /thumb/i.test(name)) return ImageIcon;
  if (/audio/i.test(type)) return AudioLines;
  if (/copy/i.test(type)) return FileText;
  if (type === "Misc.") {
    if (/audio|\.(mp3|wav|m4a)$/i.test(name)) return AudioLines;
    if (/copy|script|caption|doc|brief/i.test(name)) return FileText;
    return FileIcon;
  }
  return Film;
}

// where the link goes, in words
function source(link: string | null) {
  if (!link) return "No link yet";
  try {
    const host = new URL(link).hostname.replace(/^www\./, "");
    if (host.endsWith("drive.google.com") || host.endsWith("docs.google.com")) return "Google Drive";
    if (host === "f.io" || host.endsWith("frame.io")) return "Frame.io";
    if (host.endsWith("dropbox.com")) return "Dropbox";
    if (host.endsWith("youtube.com") || host === "youtu.be") return "YouTube";
    return host;
  } catch {
    return "Link";
  }
}

// kinds: its tags, or its type when it has none; tagged: which of those are tags
type Row = { id: string; name: string; type: string; link: string | null; sub: string; kinds: string[]; tagged: boolean; asset?: ProjectAssetData; due?: string | null; draft?: string | null; delivered?: { on: string | null } | null };

// A project's files as one quiet list: a tab per kind of work (All first),
// a row per file — what it is, its tags, where it lives, and a click opens
// it. The same list on the team's page and the client's; the client's has
// no controls.
export function ProjectFiles({
  projectId,
  assets,
  delivered = [],
  readOnly = false,
  tagOptions = [],
  tagTeamId,
}: {
  projectId: string;
  assets: ProjectAssetData[];
  // Finished tasks belong here, not in the task list: once it's delivered a
  // task *is* its file. Not editable from here — it's still a task, and it's
  // edited as one.
  delivered?: DeliveredFile[];
  // the client's own page: the files, without the controls
  readOnly?: boolean;
  // the tags a file can be given (the same as a task's kinds of work)
  tagOptions?: Tag[];
  // given, a new tag can be added from the form, into this department
  tagTeamId?: string;
}) {
  const router = useRouter();
  const [editingId, setEditingId] = useState<string | null>(null);
  // a file opens its task's history, never its link (Abhishek, 21 Nov 2026):
  // who made it, each stage and who moved it; the file is a button away in it
  const [task, setTask] = useState<{ card: WorkCard; data: Overview } | null>(null);
  const taskDialog = useRef<HTMLDialogElement>(null);
  // the task behind a row: a delivered task is its own row; a file, the task filling it
  const taskOf = (r: Row) => (r.type === "delivered" ? r.id : (r.asset?.task?.id ?? null));
  async function openTaskOf(taskId: string) {
    const res = await openFileTask(taskId).catch(() => null);
    if (!res) return setError("That task couldn't be opened.");
    setTask(res);
    taskDialog.current?.showModal();
  }
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState("all");

  const kindsOf = (tags: Tag[] | undefined, fallback: string) =>
    tags?.length ? { kinds: tags.map((t) => t.name), tagged: true } : { kinds: [fallback], tagged: false };
  const rows: Row[] = [
    ...delivered.map((d) => ({
      id: d.id,
      name: d.title,
      type: "delivered",
      link: d.link,
      // untagged, it's already filed under "Delivered": just the day
      sub: d.tags?.length ? `Delivered ${formatDate(d.at)}` : formatDate(d.at),
      ...kindsOf(d.tags, "Delivered"),
    })),
    ...assets.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.contentType,
      // the final file once it's in; until then the task's review link
      link: a.link ?? a.task?.review ?? null,
      // where it lives; the task's stage is in its window, not here
      // (Abhishek, 27 Oct 2026); when it's due sits on the right
      sub: source(a.link ?? a.task?.review ?? null),
      due: a.dueDate ?? null,
      draft: a.draftDate ?? null,
      delivered: a.delivered ?? null,
      asset: a,
      ...kindsOf(a.tags, typeKind(a.contentType)),
    })),
  ];
  // tabs: the tags in their own order, then any types without a tag, Other last
  const tagOrder = tagOptions.map((t) => t.name);
  const rank = (k: string) => (k === "Other" ? 999 : tagOrder.includes(k) ? tagOrder.indexOf(k) : 500);
  const counts = rows.reduce<Record<string, number>>((acc, r) => {
    for (const k of r.kinds) acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});
  const kinds = Object.keys(counts).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  rows.sort((x, y) => rank(x.kinds[0]) - rank(y.kinds[0]) || x.kinds[0].localeCompare(y.kinds[0]));
  // a tab whose last file was just removed falls back to All
  const shown = tab !== "all" && counts[tab] ? tab : "all";
  const visible = shown === "all" ? rows : rows.filter((r) => r.kinds.includes(shown));
  // a draft column only where some file shown has a draft date
  const anyDraft = visible.some((r) => r.draft);
  // and a delivery column only where some file shown has a delivery date
  const anyDue = visible.some((r) => r.due || r.delivered);
  // and Approve's column only while some file shown is still to approve
  const anyApprove = !readOnly && visible.some((r) => r.asset?.approve);
  // the task's history: its place kept on every row once any has one, so
  // the dates and Approve line up row under row (Abhishek, 7 Dec 2026)
  const anyHistory = !readOnly && visible.some((r) => taskOf(r));

  async function remove(id: string) {
    const res = await deleteProjectAsset(id);
    if (res.error) setError(res.error);
    else router.refresh();
  }

  return (
    // read-only, it sits under a heading of the client page's own
    <section className={readOnly ? undefined : "mt-6"}>
      {!readOnly && (
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium">
            Files {rows.length > 0 && <span className="ml-1 font-normal text-muted">{rows.length}</span>}
          </h2>
          <button onClick={() => setAdding(true)} className="btn btn-sm btn-add flex items-center gap-1.5">
            <Plus size={13} /> Add file
          </button>
        </div>
      )}

      {error && <p className="mb-3 text-xs text-red-300">{error}</p>}

      {adding && (
        <div className="fade-in panel mb-4 rounded-2xl">
          <AssetForm
            tagOptions={tagOptions}
            tagTeamId={tagTeamId}
            onCancel={() => setAdding(false)}
            onSubmit={async (input) => {
              const res = await addProjectAsset(projectId, input);
              if (res.error) return res.error;
              setAdding(false);
              router.refresh();
              return null;
            }}
          />
        </div>
      )}

      {rows.length === 0 ? (
        !adding && <p className="text-sm text-muted">No files yet.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {kinds.length > 1 && (
            <div role="tablist" aria-label="File types" className="panel-soft flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl p-1">
              {["all", ...kinds].map((t) => {
                const on = shown === t;
                return (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setTab(t)}
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                      on ? "selected" : "border border-transparent text-muted hover:text-foreground"
                    }`}
                  >
                    {t === "all" ? "All" : t}
                    <span className="text-xs tabular-nums text-muted/70">{t === "all" ? rows.length : counts[t]}</span>
                  </button>
                );
              })}
            </div>
          )}

          <ul key={shown} className="fade-in panel divide-y divide-white/[0.05] overflow-hidden rounded-2xl">
            {visible.map((r) => {
              if (r.asset && editingId === r.id) {
                const a = r.asset;
                return (
                  <li key={r.id} className="p-3">
                    <AssetForm
                      initial={a}
                      tagOptions={tagOptions}
                      tagTeamId={tagTeamId}
                      onCancel={() => setEditingId(null)}
                      onSubmit={async (input) => {
                        const res = await updateProjectAsset(a.id, input);
                        if (res.error) return res.error;
                        setEditingId(null);
                        router.refresh();
                        return null;
                      }}
                    />
                  </li>
                );
              }
              const Icon = r.type === "delivered" ? Film : iconFor(r.type, r.name);
              // a file with nothing to open yet reads as not there yet: its
              // icon and name faded; its dates and buttons stay as they are
              // (Abhishek, 21 Nov 2026)
              const dim = r.link ? "" : "opacity-80";
              // its tags as chips; a file with none says its type, quietly
              return (
                <li key={r.id} className="group relative flex items-center gap-3 px-4 py-3 transition-colors duration-200 hover:bg-white/[0.03] max-md:flex-wrap">
                  <span className={`badge flex size-9 shrink-0 items-center justify-center rounded-xl ${dim}`}>
                    <Icon size={16} />
                  </span>
                  <span className={`min-w-0 flex-1 ${dim}`}>
                    {/* the whole row opens the video (Abhishek, 21 Nov 2026:
                        "when we click it should open the videos"); on our
                        side a file with a task but no link yet opens the
                        task's history, which the clock beside the buttons
                        opens for any file with a task */}
                    {!readOnly && !r.link && taskOf(r) ? (
                      <button
                        type="button"
                        onClick={() => openTaskOf(taskOf(r)!)}
                        className="block w-full truncate text-left text-sm text-foreground after:absolute after:inset-0"
                      >
                        {r.name}
                      </button>
                    ) : r.link ? (
                      // the whole row opens the file; the buttons sit above it
                      <a
                        href={r.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block truncate text-sm text-foreground after:absolute after:inset-0"
                      >
                        {r.name}
                      </a>
                    ) : (
                      <span className="block truncate text-sm text-muted">{r.name}</span>
                    )}
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted">
                      {r.tagged ? r.kinds.map((k) => <TaskTagChip key={k} name={k} />) : <span className="shrink-0">{r.kinds[0]}</span>}
                      <span className="flex min-w-0 items-center gap-0.5">
                        <span className="truncate">· {r.sub}</span>
                        {r.link && <ArrowUpRight size={11} className="shrink-0" />}
                      </span>
                    </span>
                  </span>
                  {/* its two dates, each named (Abhishek, 2 Nov 2026): the first
                      draft's in yellow, for the clients who approve one, and
                      delivery in green. Each on one line in a slot wide enough
                      for it, and the arrow's place kept, so they line up row
                      under row; a column no file shown has stays out */}
                  {/* a phone: they take their own line under the name, so the
                      name isn't squeezed away */}
                  <span className={`contents max-md:order-last max-md:basis-full max-md:flex-wrap max-md:gap-1.5 max-md:pl-12 ${r.draft || r.due || r.delivered || (!readOnly && r.asset?.approve) ? "max-md:flex" : "max-md:hidden"}`}>
                    {anyDraft && (
                      <span className="flex shrink-0 justify-end md:w-[11.5rem] max-md:empty:hidden">
                        {r.draft && (
                          <span className="flex items-center gap-1.5 rounded-full border border-amber-400/20 bg-amber-400/10 px-2 py-0.5 text-[12px] font-medium whitespace-nowrap tabular-nums text-amber-300">
                            <PenLine size={11} className="shrink-0" />
                            Draft: {formatDate(`${r.draft}T00:00:00Z`)}
                          </span>
                        )}
                      </span>
                    )}
                    {anyDue && (
                      <span className="flex shrink-0 justify-end md:w-[12.5rem] max-md:empty:hidden">
                        {/* once its Drive link is in, the day it was delivered
                            in place of the day it was due (Abhishek, 23 Nov 2026) */}
                        {(r.delivered || r.due) && (
                          <span className="flex items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2 py-0.5 text-[12px] font-medium whitespace-nowrap tabular-nums text-emerald-300">
                            <CalendarCheck size={11} className="shrink-0" />
                            {r.delivered
                              ? r.delivered.on
                                ? `Delivered: ${formatDate(`${r.delivered.on}T00:00:00Z`)}`
                                : "Delivered"
                              : `Delivery: ${formatDate(`${r.due}T00:00:00Z`)}`}
                          </span>
                        )}
                      </span>
                    )}
                    {anyApprove && (
                      <span className="flex shrink-0 justify-end md:w-[7.25rem] max-md:empty:hidden">
                        {r.asset?.approve && <ApproveFile fileId={r.asset.id} name={r.name} {...r.asset.approve} />}
                      </span>
                    )}
                  </span>
                  <span className="flex w-[15px] shrink-0">
                    {r.link && <ArrowUpRight size={15} className="text-muted opacity-0 transition-opacity duration-200 group-hover:opacity-100" />}
                  </span>
                  {/* Always there, at full strength (Abhishek, 21 Nov 2026): a
                      touchscreen never hovers, and faint read as off. */}
                  {anyHistory &&
                    (taskOf(r) ? (
                      <button
                        type="button"
                        onClick={() => openTaskOf(taskOf(r)!)}
                        title="The task's history"
                        aria-label={`The history of ${r.name}`}
                        className="relative z-10 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-white/[0.06] hover:text-foreground"
                      >
                        <History size={14} />
                      </button>
                    ) : (
                      <span aria-hidden className="size-8 shrink-0 max-md:hidden" />
                    ))}
                  {!readOnly && r.asset && (
                    <span className="relative z-10 flex shrink-0 items-center gap-0.5">
                      <button
                        onClick={() => setEditingId(r.id)}
                        title="Edit the name, type or link"
                        aria-label={`Edit ${r.name}`}
                        className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-white/[0.06] hover:text-foreground"
                      >
                        <Pencil size={14} />
                      </button>
                      <ConfirmButton
                        confirm="Remove"
                        message={`Remove "${r.name}" from this project? Only the link is removed; the file itself stays where it's stored.`}
                        onConfirm={() => remove(r.id)}
                        className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-white/[0.06] hover:text-red-400"
                      >
                        <Trash2 size={14} aria-label={`Remove ${r.name}`} />
                      </ConfirmButton>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {!readOnly && <TaskDialog dialog={taskDialog} card={task?.card ?? null} data={task?.data} canDelete={false} />}
    </section>
  );
}

function AssetForm({
  initial,
  tagOptions,
  tagTeamId,
  onCancel,
  onSubmit,
}: {
  initial?: ProjectAssetData;
  tagOptions: Tag[];
  tagTeamId?: string;
  onCancel: () => void;
  onSubmit: (input: { name: string; contentType: string; link: string; tagIds: string[]; dueDate: string; draftDate: string }) => Promise<string | null>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  // a new file's type is what its name says until one is picked (Abhishek, 14
  // Dec 2026): it started as Long-form, so a "YouTube Copy" left at that went
  // in Drive's Full Length folder
  const [pickedType, setPickedType] = useState<string | null>(initial?.contentType ?? null);
  const contentType = pickedType ?? typeNamed(name);
  const [link, setLink] = useState(initial?.link ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initial?.tags?.map((t) => t.id) ?? []);
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  const [draftDate, setDraftDate] = useState(initial?.draftDate ?? "");
  // tags added from this form, shown and picked at once
  const [added, setAdded] = useState<Tag[]>([]);
  // and any it already carries from elsewhere, so they can still be taken off
  const options = [...tagOptions, ...(initial?.tags ?? []).filter((t) => !tagOptions.some((o) => o.id === t.id)), ...added];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    const err = await onSubmit({ name, contentType, link, tagIds, dueDate, draftDate });
    setSaving(false);
    if (err) setError(err);
  }

  const task = initial?.task;
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-white/[0.02] p-3">
      {/* the task behind it, to read (Abhishek, 27 Oct 2026): the name it was
          made with in production, who did it, where it is now */}
      {task && (task.by || task.original || task.stage) && (
        <dl className="flex flex-wrap gap-x-6 gap-y-1.5 rounded-lg bg-white/[0.03] px-3 py-2.5 text-xs">
          {task.original && task.original !== task.title && <Fact label="Made as" value={task.original} />}
          <Fact label="By" value={task.by ?? "Not assigned"} />
          {task.stage && <Fact label="Stage" value={task.stage} />}
          {task.deliveredOn && <Fact label="Delivered" value={formatDate(`${task.deliveredOn}T00:00:00Z`)} />}
        </dl>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="File name"
          className={`${field} sm:flex-1`}
        />
        <div className="sm:w-52">
          <Dropdown value={contentType} options={TYPE_OPTIONS} onChange={setPickedType} />
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" className={`${field} sm:flex-1`} />
        <div className="sm:w-44">
          <DatePicker value={draftDate} onChange={setDraftDate} placeholder="Draft date" />
        </div>
        <div className="sm:w-44">
          <DatePicker value={dueDate} onChange={setDueDate} placeholder="Delivery date" />
        </div>
      </div>
      {(options.length > 0 || tagTeamId) && (
        // the same kinds of work a task is tagged with
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted">Tags</span>
          {options.map((t) => {
            const on = tagIds.includes(t.id);
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => setTagIds((ids) => (on ? ids.filter((i) => i !== t.id) : [...ids, t.id]))}
                className={`rounded-lg px-2.5 py-1 text-xs transition-colors duration-200 ${
                  on ? "selected" : "border border-white/[0.08] text-muted hover:text-foreground"
                }`}
              >
                {t.name}
              </button>
            );
          })}
          {tagTeamId && (
            <AddInline
              label="Tag"
              onAdd={async (tagName) => {
                const res = await createWorkTag(tagName, tagTeamId);
                if (res.error || !res.id) {
                  setError(res.error ?? "That tag couldn't be added.");
                  return res.error ?? "error";
                }
                setError(null);
                setAdded((a) => [...a, { id: res.id!, name: res.name! }]);
                setTagIds((ids) => [...ids, res.id!]);
                return undefined;
              }}
            />
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} className="btn btn-sm btn-ghost flex items-center gap-1.5">
          <X size={13} /> Cancel
        </button>
        <button
          onClick={submit}
          disabled={saving}
          className="btn btn-sm btn-glow flex items-center gap-1.5 disabled:opacity-60"
        >
          <Check size={13} /> {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

// one fact about the task behind a placeholder: a quiet label, then its value
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-foreground">{value}</dd>
    </div>
  );
}
