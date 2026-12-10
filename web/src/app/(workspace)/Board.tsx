"use client";

import { Fragment, useOptimistic, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ShieldAlert, Trash2, X } from "lucide-react";
import { TaskCard, STATUS_STYLE, extraFieldFor, tierFor, type TaskCardData } from "./TaskCard";
import { NewTaskRow } from "./NewTaskRow";
import { StickyColumns, scrollPageNearEdge } from "./StickyColumns";
import { TaskRow } from "./TaskRow";
import { deleteTasks, moveTask, reorderTask } from "./actions";
import { ConfirmButton } from "./ConfirmButton";
import { linkProblem, pickLink } from "@/lib/links";
import { STAGE } from "@/lib/stages";
import { ALL_STATUSES, canTransition, type Role, type TaskStatus } from "@/lib/workflow";
import type { TaskTagOption } from "./TaskTagPicker";
import { closeOnBackdrop } from "./dialog";
import { GradePicker } from "./GradePicker";
import { needsGrade } from "@/lib/videoScore";
import { projectLabel } from "@/lib/projectOrder";

export type Column = { status: TaskStatus; label: string; dot: string };

export const ALL_COLUMNS: Column[] = ALL_STATUSES.map((status) => ({
  status,
  label: STAGE[status].label,
  dot: STAGE[status].dot,
}));

// the live board for everyone — admin, core, and editors alike. Editors just
// can't act past "Final export ready" (only ops moves it to Delivered), and
// only see their own tasks (enforced in page.tsx, not here). Once a task is
// actually delivered it's done, so it drops off the board into History.
export const BOARD_COLUMNS: Column[] = ALL_COLUMNS.filter((c) => c.status !== "delivered_and_uploaded");

// client.id (not just its name) so NewTaskRow can offer a client-first
// picker instead of one flat "every project from every client" list
type Project = { id: string; name: string; client: { id: string; name: string } };
type Editor = { id: string; name: string };

// the task already has a Frame.io/Drive link on file from an earlier pass
// (e.g. it was sent for approval once, sent back for revision, and is now
// being resubmitted) — prefill instead of making them retype the same link
// every time it crosses this same status again.
function existingLinkValue(task: TaskCardData | undefined, field: "frameioLink" | "driveLink" | "reviewNotes"): string {
  if (!task || field === "reviewNotes") return "";
  // a design's one link may be on file as its review link
  return task[field] ?? (task.workflow === "design" ? task.frameioLink : null) ?? "";
}

// hides raw Prisma/connection-string errors (expected on the demo page,
// which has no real database) behind one clear sentence

function friendlyError(message: string): string {
  if (/database|connection string|prisma/i.test(message)) {
    return "Not connected to a real database yet. This demo page can't save changes until Supabase is set up.";
  }
  return message || "Couldn't move that task.";
}

export function Board({
  tasks,
  projects,
  clients,
  editors,
  actingUserId,
  actingRole,
  canCreate = true,
  columns = BOARD_COLUMNS,
  taskTags = [],
  layout = "board",
}: {
  tasks: TaskCardData[];
  projects: Project[];
  // a new task's clients, when every current one is offered
  clients?: { id: string; name: string }[];
  editors: Editor[];
  actingUserId: string;
  actingRole: Role;
  canCreate?: boolean;
  columns?: Column[];
  taskTags?: TaskTagOption[];
  // the same tasks, same drag-and-drop and same rules, as columns of cards
  // or as a list of rows grouped by stage
  layout?: "board" | "list";
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // where the dragged card will land, shown as a slot of its size (as on the
  // Sales boards): the stage it's over and its place among the others there
  const [over, setOver] = useState<{ status: TaskStatus; index: number } | null>(null);
  const [dragHeight, setDragHeight] = useState(0);
  const endDrag = () => {
    setDraggingId(null);
    setOver(null);
  };
  // Picking several rows at once, to delete them in one go. List view only:
  // the board's cards are for dragging, and a checkbox on each would be in
  // the way of the thing they're actually for.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const canSelect = layout === "list" && actingRole !== "employee";
  const toggleSelected = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function deleteSelected() {
    setDeleting(true);
    const res = await deleteTasks([...selected]);
    setDeleting(false);
    if (res.error) return;
    setSelected(new Set());
    router.refresh();
  }
  // a move waiting on a link, a grade (a video's first review), or both
  const [pending, setPending] = useState<{ taskId: string; to: TaskStatus; sortOrder: number; grading: boolean } | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [grade, setGrade] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // the card moves the instant you drop it — the server round-trip (and
  // router.refresh() reconciling with the real DB state once it lands)
  // happens in the background instead of blocking the visual move
  const [optimisticTasks, applyOptimistic] = useOptimistic(
    tasks,
    (state, update: { taskId: string; sortOrder: number; status?: TaskStatus; tier?: string | null }) =>
      state.map((t) =>
        t.id === update.taskId
          ? { ...t, sortOrder: update.sortOrder, ...(update.status ? { status: update.status } : {}), ...(update.tier !== undefined ? { tier: update.tier } : {}) }
          : t
      )
  );

  function commitMove(to: TaskStatus, taskId: string, sortOrder: number, extra: Record<string, string> = {}) {
    startTransition(async () => {
      // a grade colours the card at once (gold for S, green for A+); the
      // real tier, after mistakes, arrives with the refresh
      applyOptimistic({ taskId, sortOrder, status: to, ...(extra.grade ? { tier: tierFor(extra.grade) } : {}) });
      try {
        const result = await moveTask(taskId, to, { ...extra, sortOrder });
        if (result?.error) {
          setError(friendlyError(result.error));
          return;
        }
        router.refresh();
      } catch (err) {
        setError(friendlyError(err instanceof Error ? err.message : ""));
      }
    });
  }

  function commitReorder(taskId: string, sortOrder: number) {
    startTransition(async () => {
      applyOptimistic({ taskId, sortOrder });
      try {
        // no router.refresh() here — a pure reorder doesn't change anything
        // any other Server Component reads, so the optimistic state is
        // already the final answer. Refreshing after every single drag was
        // firing a full RSC refetch per drop; chaining several reorders in
        // a row queued up overlapping refetches that raced the optimistic
        // state and landed as the exact "stuck/laggy" symptom reported.
        const result = await reorderTask(taskId, sortOrder);
        if (result?.error) setError(friendlyError(result.error));
      } catch (err) {
        setError(friendlyError(err instanceof Error ? err.message : ""));
      }
    });
  }

  function columnOf(status: TaskStatus) {
    return optimisticTasks.filter((t) => t.status === status).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // same rule the status dropdown already filters its options by — dragging
  // shouldn't offer a move the workflow wouldn't let you pick from the menu
  function canDropInto(task: TaskCardData | undefined, to: TaskStatus): boolean {
    if (!task) return false;
    if (task.status === to) return true; // reordering within the same column, not a status change
    const isAssignee = task.assignedTo?.id === actingUserId || !!task.shares?.length;
    return canTransition(task.status, to, { role: actingRole, isAssignee }, task.workflow);
  }

  // Figures out where in the column the drop should land by comparing the
  // cursor's Y position against every remaining card's own vertical
  // midpoint — cursor above a card's midpoint means "insert before it",
  // below means "keep looking" (falling through the loop means "insert at
  // the end"). This runs once per drop, over every card in the column, so
  // it doesn't depend on which specific nested element inside a card
  // happened to be the drop's event target, or on that one card's own
  // bounding box in isolation — both of which turned out fragile in
  // practice (per-card top/bottom-half hit-testing kept only working for
  // "drop near the top", never reliably for "drop at the bottom" once a
  // column had a few cards in it).
  function dropSortOrder(columnTasks: TaskCardData[], excludeId: string, container: HTMLElement, clientY: number): number {
    const remaining = columnTasks.filter((t) => t.id !== excludeId);
    const cardEls = Array.from(container.querySelectorAll<HTMLElement>("[data-task-id]"));
    let insertIdx = remaining.length;
    for (const el of cardEls) {
      const id = el.dataset.taskId;
      if (!id || id === excludeId) continue;
      const idx = remaining.findIndex((t) => t.id === id);
      if (idx === -1) continue;
      const rect = el.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        insertIdx = idx;
        break;
      }
    }
    const before = remaining[insertIdx];
    const after = remaining[insertIdx - 1];
    if (before && after) return (before.sortOrder + after.sortOrder) / 2;
    if (before) return before.sortOrder - 1;
    if (after) return after.sortOrder + 1;
    return 0;
  }

  // HTML5 drag doesn't scroll a container on its own, and the board is its
  // own scroll container in both directions. Without this you can't drag to
  // a stage that's off to the side, and — the one that actually bites —
  // you can't drag the last card of a long column anywhere above the fold,
  // because the board won't follow you up.

  // one drop handler per column, attached to the whole card-list container
  // (not per card) — covers dropping on a card, between cards, or in the
  // empty space below the last one, all the same way
  // where in a stage a card dragged at `y` lands, among the other cards:
  // before the first whose middle is below the pointer, or at the end
  function landingIndex(column: HTMLElement, y: number, dragId: string) {
    const cards = [...column.querySelectorAll<HTMLElement>("[data-task-id]")].filter((el) => el.dataset.taskId !== dragId);
    const i = cards.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return i < 0 ? cards.length : i;
  }

  function handleColumnDrop(to: TaskStatus, e: React.DragEvent<HTMLDivElement>) {
    const taskId = draggingId;
    endDrag();
    if (!taskId) return;
    const draggedTask = optimisticTasks.find((t) => t.id === taskId);
    if (!canDropInto(draggedTask, to)) {
      setError("Only the operations team can move a task to that stage.");
      return;
    }

    const sortOrder = dropSortOrder(columnOf(to), taskId, e.currentTarget, e.clientY);

    if (draggedTask?.status === to) {
      commitReorder(taskId, sortOrder);
      return;
    }
    const extra = extraFieldFor(to, draggedTask?.workflow, !!draggedTask?.frameioLink);
    const grading = !!draggedTask && needsGrade(draggedTask, to, actingRole);
    if (extra || grading) {
      setPending({ taskId, to, sortOrder, grading });
      setInputValue(extra ? existingLinkValue(draggedTask, extra.field) : "");
      setGrade("");
      dialogRef.current?.showModal();
      return;
    }
    commitMove(to, taskId, sortOrder);
  }

  const pendingTask = pending ? optimisticTasks.find((t) => t.id === pending.taskId) : undefined;

  function confirmDialog() {
    if (!pending) return;
    const extra = extraFieldFor(pending.to, pendingTask?.workflow, !!pendingTask?.frameioLink);
    const fields: Record<string, string> = {};
    // checked before the prompt closes, so a bad link can be fixed right
    // here instead of failing afterwards and needing the drag done again
    if (extra) {
      const link = pickLink(inputValue);
      if (!link) return setLinkError(linkProblem(inputValue, extra.label, extra.placeholder));
      fields[extra.field] = link;
    }
    if (pending.grading) {
      if (!grade) return setLinkError("Pick a grade for this video.");
      fields.grade = grade;
    }
    commitMove(pending.to, pending.taskId, pending.sortOrder, fields);
    dialogRef.current?.close();
    setPending(null);
  }

  const extraField = pending ? extraFieldFor(pending.to, pendingTask?.workflow, !!pendingTask?.frameioLink) : undefined;

  // a list's heading: a dot, the stage, a count — quieter than the board's pill
  function listTitle(col: Column) {
    return (
      <div className="flex items-center gap-2 px-1 text-sm">
        <span className={`size-2 rounded-full ${col.dot}`} />
        <span className="font-medium">{col.label}</span>
        <span className="text-xs tabular-nums text-muted">{columnOf(col.status).length}</span>
      </div>
    );
  }

  function stageHeader(col: Column) {
    return (
      <div
        key={col.status}
        className={`status-pop flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium ${STATUS_STYLE[col.status]}`}
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${col.dot}`} />
        <span className="truncate whitespace-nowrap">{col.label}</span>
        <span className="ml-auto rounded-full bg-black/20 px-2 text-xs">{columnOf(col.status).length}</span>
      </div>
    );
  }

  // One stage's drop target: its cards (or rows), each draggable
  function dropZone(col: Column) {
    const columnTasks = columnOf(col.status);
    const list = layout === "list";
    // the slot where the dragged card will land, unless that's where it already is
    const rest = columnTasks.filter((t) => t.id !== draggingId);
    const from = columnTasks.findIndex((t) => t.id === draggingId);
    const slotAt = draggingId && over?.status === col.status && over.index !== from ? over.index : -1;
    const slot = <div key="slot" style={{ height: dragHeight || 56 }} className={`fade-in shrink-0 border border-dashed border-white/15 bg-white/[0.03] ${list ? "" : "rounded-2xl"}`} />;
    const empty = columnTasks.length === 0;
    // a list's first stage opens with its own "Add a task" row
    const addRow = list && col.status === "queued" && canCreate;
    return (
      <div
        className={
          !list
            ? "flex min-h-24 min-w-0 flex-1 flex-col gap-3 max-md:min-h-0"
            : empty && !addRow
              ? // still a drop target while empty; it only shows as one mid-drag
                `rounded-2xl border border-dashed transition-colors ${draggingId ? "border-white/20" : "border-transparent"}`
              : "flex flex-col divide-y divide-white/[0.05] overflow-hidden panel-soft rounded-2xl"
        }
        onDragOver={(e) => {
          e.preventDefault();
          if (!draggingId) return;
          // a slot only where the card may go
          if (!canDropInto(optimisticTasks.find((t) => t.id === draggingId), col.status)) return over && setOver(null);
          const index = landingIndex(e.currentTarget, e.clientY, draggingId);
          if (over?.status !== col.status || over.index !== index) setOver({ status: col.status, index });
        }}
        onDrop={(e) => {
          e.preventDefault();
          handleColumnDrop(col.status, e);
        }}
      >
        {addRow && (
          <NewTaskRow projects={projects} clients={clients} editors={editors} taskTags={taskTags} canCreateProject={actingRole !== "employee"} trigger="row" />
        )}
        {columnTasks.map((task) => (
          <Fragment key={task.id}>
          {slotAt >= 0 && rest[slotAt]?.id === task.id && slot}
          <div
            data-task-id={task.id}
            draggable
            onDragStart={(e) => {
              setDragHeight(e.currentTarget.offsetHeight);
              setDraggingId(task.id);
            }}
            // safety net: if the drop lands somewhere that never calls
            // handleColumnDrop (outside any dropzone, Escape, the browser
            // chrome), draggingId was never cleared — the card stayed stuck
            // at 40% opacity until the next drag. This always fires.
            onDragEnd={endDrag}
            className={`${list ? "cursor-grab active:cursor-grabbing" : ""} ${draggingId === task.id ? "opacity-40" : ""}`}
          >
            {list ? (
              <TaskRow
                task={task}
                clientName={task.project.client.name}
                subtitle={[task.project.client.name, projectLabel(task.project)].filter(Boolean).join(" · ")}
                editors={editors}
                projects={projects}
                actingUserId={actingUserId}
                actingRole={actingRole}
                taskTags={taskTags}
                selected={selected.has(task.id)}
                onSelect={canSelect ? toggleSelected : undefined}
                flat
              />
            ) : (
              <TaskCard
                task={task}
                clientName={task.project.client.name}
                editors={editors}
                projects={projects}
                actingUserId={actingUserId}
                actingRole={actingRole}
                taskTags={taskTags}
              />
            )}
          </div>
          </Fragment>
        ))}
        {slotAt >= 0 && slotAt >= rest.length && slot}
        {list ? (
          empty &&
          !addRow && <p className="px-1 py-1.5 text-xs text-muted/60">{draggingId ? "Drop to move here" : "Nothing here"}</p>
        ) : (
          // guaranteed droppable cushion below the last card
          <div className="h-6 shrink-0" />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {error && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
          <div className="glass flex max-w-sm flex-col items-center gap-4 rounded-xl p-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-400/15">
              <ShieldAlert size={22} className="text-red-300" />
            </div>
            <p className="text-sm text-foreground">{error}</p>
            <button onClick={() => setError(null)} className="btn btn-glow">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <dialog
        ref={dialogRef}
        onClose={() => {
          setPending(null);
          setLinkError(null);
        }}
        // clicking the dim area around it dismisses it, like every dialog
        {...closeOnBackdrop}
        // Tailwind's reset zeroes out margin, which is what the browser
        // normally uses to center a <dialog> — so we center it explicitly.
        className="glass fixed top-1/2 left-1/2 m-0 -translate-x-1/2 -translate-y-1/2 rounded-xl p-4 text-foreground"
      >
        {(extraField || pending?.grading) && (
          <form
            method="dialog"
            className="flex w-80 flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              confirmDialog();
            }}
          >
            {pending?.grading && (
              <div className={extraField ? "mb-2" : ""}>
                <GradePicker
                  value={grade}
                  onChange={(g) => {
                    setGrade(g);
                    setLinkError(null);
                  }}
                />
              </div>
            )}
            {extraField && (
              <>
                <p className="text-sm font-medium">{extraField.label}</p>
                <input
                  autoFocus={!pending?.grading}
                  value={inputValue}
                  onChange={(e) => {
                    setInputValue(e.target.value);
                    setLinkError(null);
                  }}
                  placeholder={extraField.placeholder}
                  aria-invalid={!!linkError}
                  className={`rounded-md border bg-surface-2 px-2 py-1 text-sm ${linkError ? "border-red-400/60" : "border-border"}`}
                />
              </>
            )}
            {linkError && (
              <p role="alert" className="text-xs text-red-300">
                {linkError}
              </p>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <button type="button" onClick={() => dialogRef.current?.close()} className="btn btn-ghost">
                Cancel
              </button>
              <button type="submit" className="btn btn-glow">
                Confirm
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Sits above the Notion buttons rather than over them, and only while
          something is actually ticked. */}
      {selected.size > 0 && (
        <div className="fade-in fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-xl popover px-4 py-2.5 shadow-xl">
          <span className="text-sm">
            {selected.size} task{selected.size === 1 ? "" : "s"} selected
          </span>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="btn btn-sm btn-ghost"
          >
            <X size={13} /> Clear
          </button>
          <ConfirmButton
            message={`Delete ${selected.size} task${selected.size === 1 ? "" : "s"}? This can't be undone.`}
            onConfirm={deleteSelected}
            className="btn btn-sm btn-danger"
          >
            <Trash2 size={13} /> {deleting ? "Deleting…" : "Delete"}
          </ConfirmButton>
        </div>
      )}

      {layout === "board" ? (
        // The page scrolls, the stage headers stay pinned above the cards,
        // and every column is as tall as the tallest — so a card can be
        // dropped anywhere down any column (see StickyColumns).
        <StickyColumns
          minColumn={9.5}
          columns={columns.map((col) => ({
            key: col.status,
            header: stageHeader(col),
            body: (
              <section className="flex min-w-0 flex-1 flex-col gap-3">
                {col.status === "queued" && canCreate && <NewTaskRow projects={projects} clients={clients} editors={editors} taskTags={taskTags} canCreateProject={actingRole !== "employee"} />}
                {dropZone(col)}
              </section>
            ),
          }))}
        />
      ) : (
        // Every stage in turn, its header pinned while its rows scroll past.
        // Empty stages still show, as somewhere to drop a task.
        <div className="flex flex-col gap-7" onDragOver={scrollPageNearEdge}>
          {columns.map((col) => (
            <section key={col.status} className="flex flex-col gap-1.5">
              <div className="mist-pin sticky top-[calc(-1*var(--page-pad,0px))] z-10 bg-background py-2">{listTitle(col)}</div>
              {dropZone(col)}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
