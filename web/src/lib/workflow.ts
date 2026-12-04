// Matches the team's "Editing Queue Status Guide" as the *guided* path for
// editors:
//
//   queued -> editing -> sent_for_approval -> sent_for_client_approval
//               |               |               -> revision_requested -> editing (loop)
//               |               |                                     -> sent_for_approval (resubmit directly)
//               |               -> editing (editor pulls their own submission back)
//               -> queued (editor puts it back)
//                                               -> final_export_ready -> delivered_and_uploaded
//
// Who moves what:
//  - queued:                 whoever assigns the task (admin/core)
//  - editing:                the assigned editor (from queued or after a revision)
//  - sent_for_approval:      the assigned editor (first cut is done, or a revision resubmitted)
//  - revision_requested:     ops (admin/core) ONLY — it's ops' QC verdict,
//                             not something an editor can put on their own
//                             work even to "send it back to themselves"
//  - sent_for_client_approval: ops (admin/core) only — our own review passed
//                             and it's now sitting with the client
//  - final_export_ready:     ops (admin/core) only, once the client has approved
//  - delivered_and_uploaded: internal ops (admin/core), not the editor
//
// Editors only ever drive 6 transitions: queued->editing, editing->sent_for_
// approval, editing->queued (send it back themselves), sent_for_approval->
// editing (spotted a mistake right after submitting, before ops even
// looked — but this is just "let me keep working on it", not the formal
// revision_requested verdict), and revision_requested->editing/sent_for_
// approval (skip re-editing if the fix was quick). Everything else past
// "sent for approval" is an ops call.
//
// Ops (admin + core — Ashmit, plus the core team: Abhishek, Jyotsna, Arpit)
// run the queue day to day and need to fix mistakes or skip a step without
// filing a paper trail for it, so they aren't bound by the graph below at
// all — only editors are guided through it step by step.

export type TaskStatus =
  | "queued"
  | "editing"
  | "sent_for_approval"
  | "sent_for_client_approval"
  | "revision_requested"
  | "final_export_ready"
  | "delivered_and_uploaded";

// Board column order, and the order stages are listed everywhere else.
// Revision requested sits between our own review and the client's: work
// comes back from "Sent for approval" into revision, and only once it's
// through goes out to the client.
export const ALL_STATUSES: TaskStatus[] = [
  "queued",
  "editing",
  "sent_for_approval",
  "revision_requested",
  "sent_for_client_approval",
  "final_export_ready",
  "delivered_and_uploaded",
];

// everything that hasn't shipped yet: the cutoff every live board uses
export const ACTIVE_STATUSES: TaskStatus[] = ALL_STATUSES.filter((s) => s !== "delivered_and_uploaded");

// Someone's part done (Abhishek, 23 Oct and 19 Nov 2026): Final export
// ready, or Delivered. Their finished work counts from here wherever it's
// counted (Team work, My tasks, Employees, the History export, Nyra), dated
// by the move into it (lib/delivered finishedAt), never by the task's last
// edit. Delivered alone is the client's side: what has reached them.
export const PART_DONE: TaskStatus[] = ["final_export_ready", "delivered_and_uploaded"];
// What someone is still working on: open work short of their part done.
// Every "active" or "open tasks" count uses this, so work waiting at Final
// export ready never reads as active (Abhishek, 20 Nov 2026)
export const IN_PROGRESS: TaskStatus[] = ACTIVE_STATUSES.filter((s) => !PART_DONE.includes(s));
// Done on someone's own list (Home, My tasks): their part done, or sent to
// the client for approval (Abhishek, 4 Dec 2026: "it should mark as
// complete"). The client's changes make a new task that revises it.
export const OWN_DONE: TaskStatus[] = ["sent_for_client_approval", ...PART_DONE];

// Live work, wherever it's listed: not shipped, and for a current client. A
// client put on hold takes its unfinished tasks off every board and profile
// with it. Someone's own work with no project is always theirs to finish.
// One revised for the client's changes is done, its revision live in its place
// (lib/clientChangesCheck reviseTask).
export const LIVE_TASK = { status: { in: ACTIVE_STATUSES }, revisedAs: { is: null }, project: { client: { status: "current" } } };
export const LIVE_WORK_TASK = {
  status: { not: "done" as const },
  OR: [{ projectId: null }, { project: { client: { status: "current" } } }],
};

// How a task moves, from its kind of work (TaskTag.workflow). Every one is
// a fixed set of the same stages, so grading, Frame.io, Drive and Notion
// keep working whichever it is:
//   video   the editing stages above
//   design  queued, in progress, sent for approval, revision requested, and
//           done ("Final export ready"), graded like a video
//   todo    to do, done
// Done is always delivered_and_uploaded, so History and every "finished"
// count mean the same thing for all three.
export type Workflow = "video" | "design" | "todo";
export const WORKFLOW_STAGES: Record<Workflow, TaskStatus[]> = {
  video: ALL_STATUSES,
  design: ["queued", "editing", "sent_for_approval", "revision_requested", "delivered_and_uploaded"],
  todo: ["queued", "delivered_and_uploaded"],
};
export const workflowOf = (w: string | null | undefined): Workflow => (w === "design" || w === "todo" ? w : "video");

// Raw footage and Frame.io are for video work only; anything else (a
// thumbnail, a graphic, copy) has one link, its final or Drive one (Abhishek,
// 1 Dec 2026). By its kinds of work: one that says video is, even when it's
// ticked off like a to-do ("Home Video"). With none, by how it moves.
export function isVideoWork(kinds: { name: string; workflow?: string | null }[], workflow?: string | null): boolean {
  return kinds.some((k) => k.workflow === "video" || /\bvideo\b/i.test(k.name)) || ((!kinds.length || kinds.every((k) => !k.workflow)) && workflowOf(workflow) === "video");
}

export type Role = "admin" | "core" | "employee";

export type Actor = { role: Role; isAssignee: boolean };

type Rule = { to: TaskStatus; roles: Role[]; requireAssigneeIfEmployee?: boolean };

const TRANSITIONS: Record<TaskStatus, Rule[]> = {
  queued: [{ to: "editing", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true }],
  editing: [
    { to: "sent_for_approval", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true },
    // lets an editor put something back in the queue themselves — wrong
    // assignment, not ready to start, whatever the reason — instead of
    // having to ask ops to do it
    { to: "queued", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true },
  ],
  sent_for_approval: [
    // revision_requested is ops' own QC verdict specifically — not the
    // editor's to set on themselves, even for their own submission
    { to: "revision_requested", roles: ["admin", "core"] },
    // but pulling their own submission back to keep working on it (not a
    // formal "sent back", just "I spotted a mistake") is still theirs to do
    { to: "editing", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true },
    // our review passed — it goes out to the client for sign-off
    { to: "sent_for_client_approval", roles: ["admin", "core"] },
  ],
  // waiting on the client. They either come back with changes or approve,
  // and only ops can record either verdict.
  sent_for_client_approval: [
    { to: "revision_requested", roles: ["admin", "core"] },
    { to: "final_export_ready", roles: ["admin", "core"] },
  ],
  revision_requested: [
    { to: "editing", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true },
    // lets the editor resubmit directly once the fix is done, without a
    // detour through "Editing" just to immediately move back out of it
    { to: "sent_for_approval", roles: ["admin", "core", "employee"], requireAssigneeIfEmployee: true },
  ],
  final_export_ready: [{ to: "delivered_and_uploaded", roles: ["admin", "core"] }],
  delivered_and_uploaded: [],
};

export function nextStatuses(from: TaskStatus): TaskStatus[] {
  return TRANSITIONS[from].map((r) => r.to);
}

export function canTransition(from: TaskStatus, to: TaskStatus, actor: Actor, workflow?: string | null): boolean {
  const stages = WORKFLOW_STAGES[workflowOf(workflow)];
  if (!stages.includes(to)) return false;
  if (actor.role !== "employee") return true; // ops has full manual control over the queue
  // a to-do is ticked off (or reopened) by whoever it's on
  if (workflowOf(workflow) === "todo") return actor.isAssignee;

  const rule = TRANSITIONS[from].find((r) => r.to === to);
  if (!rule) return false;
  if (!rule.roles.includes(actor.role)) return false;
  if (rule.requireAssigneeIfEmployee && !actor.isAssignee) return false;
  return true;
}

// Which statuses this person may move this task to, from where it is now.
// Ops (admin/core) has full manual override, so they get every other status
// to jump straight to; an editor only gets the guided next step(s) their
// role and assignment actually allow.
//
// Lives here rather than in a component because the board card and the
// client-overview row both need the same answer — two copies of this had
// already started to drift.
export function availableStatuses(
  from: TaskStatus,
  actor: { role: Role; isAssignee: boolean },
  workflow?: string | null
): TaskStatus[] {
  const stages = WORKFLOW_STAGES[workflowOf(workflow)];
  if (actor.role === "admin" || actor.role === "core") return stages.filter((s) => s !== from);
  if (workflowOf(workflow) === "todo") return actor.isAssignee ? stages.filter((s) => s !== from) : [];
  return nextStatuses(from).filter((to) => canTransition(from, to, actor, workflow));
}
