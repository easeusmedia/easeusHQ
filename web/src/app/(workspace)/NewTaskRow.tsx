"use client";

import { dayOf } from "@/lib/editorKpi";
import { useActionState, useCallback, useEffect, useMemo, useRef, useState, startTransition } from "react";
import { Building2, CalendarClock, Link2, MoreHorizontal, Send, User, X } from "lucide-react";
import { createTask, type TaskFormState } from "./actions";
import { ADD_BUTTON, ADD_ROW, PlusBadge } from "./AddButton";
import { useNewProject } from "./useNewProject";
import { ProjectChip, TagPill, pill } from "./composer";
import { Dropdown } from "./Dropdown";
import { DatePicker } from "./DatePicker";
import type { TaskTagOption } from "./TaskTagPicker";
import { Checkbox } from "./Checkbox";
import { keepDraft, readDraft } from "./draft";
import { Reveal } from "./Reveal";
import { closeOnBackdrop } from "./dialog";
import { isVideoWork } from "@/lib/workflow";

type Project = { id: string; name: string; client: { id: string; name: string } };
type Editor = { id: string; name: string };

const initialState: TaskFormState = {};


// A composer, not a form. What a task almost always is — a title and a
// client — is the whole of what's asked for up front; every other property
// is a chip you touch only if it applies, and the rarely-used ones (raw
// footage, a scheduled reveal, internal-only) wait behind "⋯". It used to
// lay out nine fields and every tag at once for what is usually "this video,
// this client, this editor".
export function NewTaskRow({
  projects,
  clients: allClients,
  editors,
  defaultProjectId,
  taskTags = [],
  canCreateProject = true,
  trigger = "button",
}: {
  // the board column's button, or a list's first row
  trigger?: "button" | "row";
  projects: Project[];
  // every client a task can be for, one with no project yet too; else the projects' clients
  clients?: { id: string; name: string }[];
  editors: Editor[];
  taskTags?: TaskTagOption[];
  // only ops can make a project; an editor isn't offered what would refuse them
  canCreateProject?: boolean;
  // pre-picks the project when this is embedded on that project's own page,
  // so adding a task there doesn't mean hunting it back out of the list
  defaultProjectId?: string;
}) {
  const [state, formAction, pending] = useActionState(createTask, initialState);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const preset = projects.find((p) => p.id === defaultProjectId);
  const blank = useCallback(
    () => ({
      title: "",
      notes: "",
      clientId: preset?.client.id ?? "",
      projectId: defaultProjectId ?? "",
      // an editor's only choice is themselves, so it's already made
      assignedToId: editors.length === 1 ? editors[0].id : "",
      // due the day it's set (Abhishek, 23 Oct 2026), unless picked
      dueDate: dayOf(new Date()),
      deliveryDate: "",
      scheduledFor: "",
      rawLink: "",
      finalLink: "",
      tagIds: [] as string[],
      internal: false,
    }),
    [preset, defaultProjectId, editors]
  );
  const [f, setF] = useState(blank);
  const set = (patch: Partial<ReturnType<typeof blank>>) => setF((cur) => ({ ...cur, ...patch }));

  // What's been written stays until it's added or discarded: closing only
  // puts it away, and this browser keeps it through a refresh. Read the
  // first time it opens; kept from then on. One per page it's added from.
  const draftKey = `hq.draft.task.${defaultProjectId ?? "board"}`;
  const draftLoaded = useRef(false);
  const start = blank();
  const written = (Object.keys(start) as (keyof typeof start)[]).some((k) => JSON.stringify(f[k]) !== JSON.stringify(start[k]));
  useEffect(() => {
    if (draftLoaded.current) keepDraft(draftKey, written ? f : null);
  }, [draftKey, written, f]);

  function open() {
    const today = dayOf(new Date());
    if (!draftLoaded.current) {
      draftLoaded.current = true;
      const d = readDraft<ReturnType<typeof blank>>(draftKey);
      // only a client and project that are still current
      const project = projects.find((p) => p.id === d?.projectId);
      if (d) {
        setF({
          ...blank(),
          ...d,
          clientId: project?.client.id ?? (projects.some((p) => p.client.id === d.clientId) ? (d.clientId ?? "") : preset?.client.id ?? ""),
          projectId: project?.id ?? defaultProjectId ?? "",
          assignedToId: editors.some((e) => e.id === d.assignedToId) ? (d.assignedToId ?? "") : blank().assignedToId,
          // a draft with no due day takes today's, as a new one does
          dueDate: d.dueDate || today,
        });
      }
    }
    // a day already gone (left open overnight, or an old draft) moves up to today
    setF((cur) => (cur.dueDate && cur.dueDate < today ? { ...cur, dueDate: today } : cur));
    dialogRef.current?.showModal();
  }

  function discard() {
    setF(blank());
    setMore(false);
    newProject.cancel();
    keepDraft(draftKey, null);
    dialogRef.current?.close();
  }
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<"title" | "client" | "type" | null>(null);

  const clients = useMemo(() => {
    if (allClients) return allClients;
    const byId = new Map(projects.map((p) => [p.client.id, p.client.name]));
    return [...byId.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [projects, allClients]);
  const newProject = useNewProject(f.clientId, (id) => set({ projectId: id }));
  const clientProjects = newProject.withMade(projects).filter((p) => p.client.id === f.clientId);

  // once it lands: close, and start the next one from nothing
  useEffect(() => {
    if (!state.success) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing the composer is a reaction to the task landing, not a render loop
    setF(blank());
    setMore(false);
    newProject.cancel();
    keepDraft(draftKey, null);
    dialogRef.current?.close();
    // only when a task lands — newProject is a fresh object every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.success, blank]);

  // raw footage for video work; anything else only has its final link. With
  // no type picked yet, by the types offered: the design board's are all design
  const picked = taskTags.filter((t) => f.tagIds.includes(t.id));
  const video = isVideoWork(picked.length ? picked : taskTags);
  const link = video
    ? ({ field: "rawLink", label: "Raw footage Drive link", icon: "text-blue-400" } as const)
    : ({ field: "finalLink", label: "Final or Drive link", icon: "text-emerald-400" } as const);

  // Built by hand rather than read off the DOM: most of what's picked lives
  // in chips and popovers, not form controls, and a popover that has closed
  // has taken its inputs with it.
  function submit() {
    if (!f.title.trim()) {
      setProblem("title");
      titleRef.current?.focus();
      return;
    }
    if (!f.clientId) return setProblem("client");
    // the Production board's work has a Type, which puts it in Queued: with
    // none it was a to-do, on no board (Abhishek, 13 Nov 2026)
    if (taskTags.length && !f.tagIds.length) return setProblem("type");
    setProblem(null);
    const data = new FormData();
    data.set("title", f.title);
    data.set("clientId", f.clientId);
    data.set("projectId", f.projectId);
    data.set("assignedToId", f.assignedToId);
    data.set("dueDate", f.dueDate);
    data.set("deliveryDate", f.internal ? "" : f.deliveryDate);
    data.set("scheduledFor", f.scheduledFor);
    // only the one on screen: the other may be from a type picked before
    data.set(link.field, f[link.field]);
    data.set("editingNotes", f.notes);
    data.set("tagsPresent", "1");
    for (const id of f.tagIds) data.append("tagIds", id);
    if (f.internal) data.set("internal", "on");
    startTransition(() => formAction(data));
  }

  const error =
    problem === "title"
      ? "Please give it a title."
      : problem === "client"
        ? "Pick the client it's for."
        : problem === "type"
          ? "Pick the type of work (Reel, Trailer, Thumbnail…)."
        : newProject.error ?? state.error ?? null;
  const hidden = [f.scheduledFor, f.internal].filter(Boolean).length;

  return (
    <>
      {trigger === "row" ? (
        <button type="button" onClick={open} className={ADD_ROW}>
          <PlusBadge /> Add a task
        </button>
      ) : (
        <button type="button" onClick={open} className={`${ADD_BUTTON} w-full`}>
          <PlusBadge /> New task
        </button>
      )}

      {/* a click outside puts it away, like ×: what's written stays for next
          time (the draft), and a click that only dismisses an open menu
          inside doesn't count (dialog.ts) */}
      <dialog
        ref={dialogRef}
        {...closeOnBackdrop}
        // centred like every other dialog here; opening "⋯" eases it taller
        // and it re-centres as it grows, rather than jumping
        className="glass fixed top-1/2 left-1/2 m-0 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl p-0 text-foreground"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          onKeyDown={(e) => {
            // ⌘↵ from anywhere, including the notes
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          className="flex flex-col"
        >
          {/* × puts it away; what's written stays for next time */}
          <div className="flex items-center justify-between px-5 pt-4">
            <p className="text-xs font-medium text-muted">New task</p>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close"
              className="-mr-1.5 flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground"
            >
              <X size={15} />
            </button>
          </div>
          {/* borderless, so no focus ring: the caret already says where you
              are, and a box drawn round a field that has no box looks like a
              mistake. `outline-none!` because the app's global :focus-visible
              rule is unlayered and would otherwise win over a utility. */}
          <div className="flex flex-col gap-1.5 px-5 pt-2">
            <input
              ref={titleRef}
              value={f.title}
              onChange={(e) => {
                set({ title: e.target.value });
                if (problem === "title") setProblem(null);
              }}
              placeholder="What needs editing?"
              aria-label="Title"
              autoFocus
              className="w-full bg-transparent text-lg font-medium text-foreground outline-none! placeholder:text-muted/60"
            />
            <textarea
              value={f.notes}
              onChange={(e) => set({ notes: e.target.value })}
              placeholder="Notes for the editor…"
              aria-label="Editing notes"
              rows={1}
              className="field-sizing-content max-h-48 min-h-6 w-full resize-none bg-transparent text-sm text-foreground/90 outline-none! placeholder:text-muted/60"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 px-5 pt-5 pb-4">
            <span className={`rounded-full ${problem === "client" ? "ring-1 ring-red-400/60" : ""}`}>
              <Dropdown
                pill={{ icon: <Building2 size={12} className="text-sky-400" /> }}
                value={f.clientId}
                placeholder="Client"
                options={clients.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(id) => {
                  // the old project belonged to the old client
                  set({ clientId: id, projectId: "" });
                  newProject.cancel();
                  if (problem === "client") setProblem(null);
                }}
              />
            </span>
            {/* Once there's a client: pick one of theirs, or start a new one
                right here. Left alone, the task files under the client's
                catch-all project. */}
            {f.clientId && (
              <ProjectChip
                value={f.projectId}
                onChange={(id) => set({ projectId: id })}
                projects={clientProjects}
                newProject={newProject}
                canCreate={canCreateProject}
              />
            )}
            {editors.length > 1 && (
              <Dropdown
                pill={{ icon: <User size={12} className="text-emerald-400" /> }}
                value={f.assignedToId}
                placeholder="Assignee"
                options={editors.map((e) => ({ value: e.id, label: e.name }))}
                onChange={(id) => set({ assignedToId: id })}
              />
            )}
            <DatePicker pill={{ label: "Due" }} value={f.dueDate} onChange={(v) => set({ dueDate: v })} placeholder="Due" />
            {/* internal work never reaches the client */}
            {!f.internal && (
              <DatePicker
                pill={{ icon: <Send size={12} className="text-violet-400" />, label: "Delivery" }}
                value={f.deliveryDate}
                onChange={(v) => set({ deliveryDate: v })}
                placeholder="Delivery"
              />
            )}
            {taskTags.length > 0 && (
              <span className={`rounded-full ${problem === "type" ? "ring-1 ring-red-400/60" : ""}`}>
                <TagPill
                  tags={taskTags}
                  picked={f.tagIds}
                  onChange={(ids) => {
                    set({ tagIds: ids });
                    if (problem === "type" && ids.length) setProblem(null);
                  }}
                  internal={f.internal}
                  onInternalHint={(v) => set({ internal: v })}
                />
              </span>
            )}
            {/* in view, not under "⋯": most tasks start from raw files on
                Drive (Abhishek, 28 Nov 2026); for work other than video,
                its final link (1 Dec 2026) */}
            <label className={`${pill(!!f[link.field])} min-w-0 cursor-text`}>
              <Link2 size={12} className={`shrink-0 ${link.icon}`} />
              <input
                value={f[link.field]}
                onChange={(e) => set({ [link.field]: e.target.value })}
                placeholder={link.label}
                aria-label={link.label}
                className="w-40 bg-transparent text-xs text-foreground outline-none! placeholder:text-muted"
              />
            </label>
            <button
              type="button"
              onClick={() => setMore((m) => !m)}
              aria-expanded={more}
              aria-label="More options"
              className={`${pill(more || hidden > 0)} px-2`}
            >
              <MoreHorizontal size={13} />
              {/* so something set back there isn't forgotten once it's closed */}
              {!more && hidden > 0 && <span className="tabular-nums">{hidden}</span>}
            </button>
          </div>

          <Reveal open={more}>
            <div className="flex flex-wrap items-center gap-1.5 px-5 pb-4">
              <DatePicker
                pill={{ icon: <CalendarClock size={12} className="text-orange-400" /> }}
                value={f.scheduledFor}
                // hidden till after it's due: due the day it shows
                onChange={(v) => set({ scheduledFor: v, ...(v && f.dueDate && v > f.dueDate ? { dueDate: v } : {}) })}
                placeholder="Hide until…"
              />
              <label className={`${pill(f.internal)} cursor-pointer`}>
                <Checkbox checked={f.internal} onChange={(v) => set({ internal: v })} label="Internal work" size={13} />
                Internal
              </label>
            </div>
          </Reveal>

          <div className="flex items-center justify-between gap-3 border-t border-border/60 px-5 py-3">
            {/* only ever says something when something's wrong */}
            <p className="min-w-0 truncate text-xs text-red-300">{error}</p>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={discard} className="btn btn-ghost">
                {written ? "Discard" : "Cancel"}
              </button>
              <button disabled={pending} className="btn btn-glow disabled:opacity-60">
                {pending ? "Adding…" : "Add task"}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </>
  );
}
