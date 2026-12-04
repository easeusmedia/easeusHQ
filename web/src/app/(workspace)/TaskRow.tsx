"use client";

import { useRef } from "react";
import { ExternalLink } from "lucide-react";
import { AssigneeLabel, DueDate, StageColumn, TierMark, tierClass, useTierGuess, type TaskCardData } from "./TaskCard";
import { TaskDetailsDialog } from "./TaskDetailsDialog";
import { Checkbox } from "./Checkbox";
import { StatusSelect } from "./StatusSelect";
import { TaskTagChip, type TaskTagOption } from "./TaskTagPicker";
import { STAGE } from "@/lib/stages";
import { availableStatuses, type Role } from "@/lib/workflow";
import { needsGrade } from "@/lib/videoScore";
import { useFrozen } from "./FrozenTasks";
import { warmTask } from "./taskWarm";

// One task as a list row — the same click-to-open-details behaviour the
// board cards have, so a task is editable everywhere it's shown rather
// than only on the board.
export function TaskRow({
  task,
  clientName,
  subtitle,
  editors,
  projects,
  actingUserId,
  actingRole,
  taskTags = [],
  selected,
  onSelect,
  flat = false,
}: {
  // a row inside a list's panel (the Board's list): no box of its own, and a
  // circle in the stage's colour that turns into the tick box on hover
  flat?: boolean;
  task: TaskCardData;
  clientName: string;
  subtitle: string;
  editors: { id: string; name: string }[];
  projects: { id: string; name: string; client: { id: string; name: string } }[];
  actingUserId: string;
  actingRole: Role;
  taskTags?: TaskTagOption[];
  // present only where picking several at once is allowed (the list view,
  // for admin and core) — absent, the row has no checkbox at all
  selected?: boolean;
  onSelect?: (id: string) => void;
}) {
  const frozen = useFrozen();
  const detailsRef = useRef<{ open: () => void }>(null);
  const { tier, onGrade } = useTierGuess(task);

  // whichever link matters at this stage — the same one the board card
  // shows. Openable straight from the row, so checking a cut doesn't mean
  // opening the task first.
  const spec = STAGE[task.status].link;
  const href = task[spec.field];

  const options = availableStatuses(
    task.status,
    {
      role: actingRole,
      isAssignee: task.assignedTo?.id === actingUserId,
    },
    task.workflow
  );

  return (
    <>
      <div
        {...frozen(task.id)}
        onPointerEnter={() => warmTask({ kind: "task", id: task.id })}
        onClick={() => detailsRef.current?.open()}
        className={
          (flat
            ? `group flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors duration-150 ${selected ? "bg-white/[0.05]" : "hover:bg-white/[0.03]"}`
            : `group flex w-full cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
                selected ? "border-foreground/30 bg-surface-2" : "border-border/60 bg-surface-2/40 hover:bg-surface-2"
              }`) + ` ${tierClass(tier, true)} max-lg:flex-wrap`
        }
      >
        {flat && (
          <span onClick={(e) => onSelect && e.stopPropagation()} className="relative flex size-[18px] shrink-0 items-center justify-center">
            <span
              className={`absolute inset-0 flex items-center justify-center rounded-full border-[1.5px] border-white/20 transition-opacity duration-150 ${
                !onSelect ? "" : selected ? "opacity-0" : "group-hover:opacity-0 pointer-coarse:opacity-0"
              }`}
            >
              <span className={`size-1.5 rounded-full ${STAGE[task.status].dot}`} />
            </span>
            {onSelect && (
              <span
                className={`transition-opacity duration-150 ${
                  selected
                    ? "opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100"
                }`}
              >
                <Checkbox checked={!!selected} onChange={() => onSelect(task.id)} label={`Select ${task.title}`} />
              </span>
            )}
          </span>
        )}
        {!flat && onSelect && (
          // The slot is always here, holding its width — so a row doesn't
          // shuffle sideways the moment the pointer touches it. Only the
          // checkbox itself fades in, and pointer events follow the fade so
          // an invisible one never swallows a click meant to open the task.
          <span
            onClick={(e) => e.stopPropagation()}
            className={`flex shrink-0 items-center transition-opacity duration-150 ease-out ${
              selected
                ? "opacity-100"
                : // pointer-coarse: a touchscreen has no hover (Tailwind only
                  // applies hover: where the device can), so there it's simply
                  // always shown — otherwise a phone or iPad could never select
                  "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100"
            }`}
          >
            <Checkbox checked={!!selected} onChange={() => onSelect(task.id)} label={`Select ${task.title}`} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <TierMark tier={tier} />
            <span className="block truncate text-sm">{task.title}</span>
          </span>
          <span className="block truncate text-xs text-muted">{subtitle}</span>
        </span>

        {/* below a laptop: its own line under the title, the stage at its end */}
        <span className={`contents max-lg:flex max-lg:w-full max-lg:flex-wrap max-lg:items-center max-lg:gap-x-3 max-lg:gap-y-2 max-lg:[&>:last-child]:ml-auto ${flat || onSelect ? "max-lg:pl-[calc(18px+0.75rem)]" : ""}`}>
        {task.tags.length > 0 && (
          <span className="hidden shrink-0 flex-wrap items-center gap-1 sm:flex">
            {task.tags.map((t) => (
              <TaskTagChip key={t.id} name={t.name} />
            ))}
          </span>
        )}

        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            // the row itself opens the task; this opens the file instead
            onClick={(e) => e.stopPropagation()}
            className="flex shrink-0 items-center gap-1 text-xs text-blue-400 hover:underline"
          >
            {spec.label} <ExternalLink size={11} />
          </a>
        )}

        {/* a fixed slot, so due dates line up down the list */}
        <span className="flex w-16 shrink-0 justify-end max-lg:w-auto">
          {task.dueDate && <DueDate date={task.dueDate} handedOffAt={task.handedOffAt} createdAt={task.createdAt} />}
        </span>
        {task.assignedTo && <AssigneeLabel name={task.assignedTo.name} />}
        {/* the stage is changed here, in place — it used to be a static
            badge, so moving a task on from this list meant opening it or
            going to the board. Same moveTask() and the same permission
            rules the board card uses. */}
        <StageColumn>
          <StatusSelect
            taskId={task.id}
            currentStatus={task.status}
            options={options}
                        links={{ frameioLink: task.frameioLink, driveLink: task.driveLink }}
            variant="pill"
            needsGradeOn={(to) => needsGrade(task, to, actingRole)}
            onGrade={onGrade}
            workflow={task.workflow}
          />
        </StageColumn>
        </span>
      </div>

      <TaskDetailsDialog
        ref={detailsRef}
        task={task}
        clientName={clientName}
        editors={editors}
        projects={projects}
        actingUserId={actingUserId}
        actingRole={actingRole}
        taskTags={taskTags}
      />
    </>
  );
}
