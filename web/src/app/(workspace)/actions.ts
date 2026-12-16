"use server";

import { prisma } from "@/lib/prisma";
import { ACTIVE_STATUSES, ALL_STATUSES, WORKFLOW_STAGES, canTransition, workflowOf, type Role, type TaskStatus, type Workflow } from "@/lib/workflow";
import { revalidatePath } from "next/cache";
import { linkDeliverables, looseProject } from "@/lib/deliverableLink";
import { destroySession, getRealViewer, getSessionUserId, requireOps } from "@/lib/auth";
import { dayOf } from "@/lib/editorKpi";
import { assigneeWhere, canAssign, canEditTag, effectiveRole, isFounder, setsUp } from "@/lib/scope";
import { getViewer } from "@/lib/viewer";
import { countTickAt, countTickInGrace, deleteForGood, departmentFromWords, frozenFor, recordDateChange } from "@/lib/taskTrack";
import { randomUUID } from "node:crypto";
import { withUndo } from "@/lib/undo";
import { reviseTask } from "@/lib/clientChangesCheck";
import { kindInTitle } from "@/lib/department";
import { createInNotion, pushesToNotion, updateInNotion } from "@/lib/notionPush";
import { matchClient } from "@/lib/notionMapping";
import { STAGE, movedByHand, stageChangeAction } from "@/lib/stages";
import { frameioConnected, shareFiles, shareIdFrom, type FrameioFile } from "@/lib/frameio";
import { handedOffStamp } from "@/lib/due";
import { finalLink, taskFinalLink } from "@/lib/delivered";
import { isLetter, needsGrade } from "@/lib/videoScore";
import { refreshVideoScores } from "@/lib/videoScores";
import { children, exportFolder, nameDelivered, resumableUploadUrl, uploadFromUrl } from "@/lib/drive";
import { deliveryFileName, isVertical, sameVideo } from "@/lib/driveNames";
import { driveBatchOf } from "@/lib/invoiceBatches";
import { isFix, kindsOf } from "@/lib/deliverableMatch";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { normalizeUrl } from "@/lib/links";
import { isAbhishekOrAdmin } from "@/lib/actingUser";
import { moveWorkTask } from "./my-tasks/actions";
import { fetchTaskRows, getTitleText, getStatusName, getFirstPersonName, getUrl, getDate } from "@/lib/notion";
import { SHOWN_PROJECT } from "@/lib/projectOrder";

// Every link field below goes through this before it ever reaches the DB —
// rejects anything that isn't a real http(s) URL (a bare "javascript:..."
// or "data:..." string included) instead of silently saving it and letting
// it become a live <a href> for the next person who opens the card. Empty
// input is fine (clears the field); non-empty-but-invalid is not.
function requireLinkOrNull(value: string, label: string): string | null {
  if (!value.trim()) return null;
  const normalized = normalizeUrl(value);
  if (!normalized) throw new Error(`${label} doesn't look like a valid link.`);
  return normalized;
}

// Who's doing this, from the signed-in session — never from the form or the
// call: what a request may do is decided here, by who actually sent it. An
// editor claiming to be admin in a form used to be taken at their word.
async function sessionActor() {
  const id = await getSessionUserId();
  return id ? prisma.user.findUnique({ where: { id }, select: { id: true, role: true, email: true } }) : null;
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

// Matches useActionState's (state, formData) => state contract, so a form
// that hits a validation error (a bad link, a missing field) shows that
// message inline instead of throwing all the way up to the nearest
// error.tsx — which is correct-but-jarring for something the user can
// just fix and resubmit.
// needsDriveLink: a tick refused for want of the final Drive link, so the
// tick can ask for it there and then; toClient: whether it can go to the
// client for approval instead (it hasn't yet), with the Frame.io link it has
export type TaskFormState = { error?: string; success?: boolean; needsDriveLink?: { toClient: boolean; frameioLink: string | null } };

// A Member in Production (an editor, a designer): their work is measured by
// type (a reel, a trailer, a thumbnail), on the Performance page.
const editsVideos = (u: { role: string; team: { slug: string } | null }) => u.role === "employee" && u.team?.slug === "production";
const TYPE_NEEDED = "Pick the type of work (Reel, Trailer, Podcast editing…) before giving this to an editor.";

export async function createTask(_prev: TaskFormState, formData: FormData): Promise<TaskFormState> {
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };
  const title = String(formData.get("title"));
  const clientId = String(formData.get("clientId") ?? "");
  const assignedToId = String(formData.get("assignedToId") ?? "");
  // A task can start as just a client and a title — everything else gets
  // filled in later, from the task itself. With no project picked it goes on
  // that client's own catch-all project (lib/deliverableLink looseProject).
  let projectId = String(formData.get("projectId") ?? "");
  if (!projectId && clientId) projectId = (await looseProject(clientId)) ?? "";
  let rawLink: string | null;
  let given: string | null;
  let referenceLink: string | null;
  try {
    rawLink = requireLinkOrNull(String(formData.get("rawLink") ?? ""), "Raw footage link");
    // what work other than video has instead (NewTaskRow)
    given = requireLinkOrNull(String(formData.get("finalLink") ?? ""), "Final link");
    referenceLink = requireLinkOrNull(String(formData.get("referenceLink") ?? ""), "Reference link");
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That link isn't valid." };
  }
  const editingNotes = String(formData.get("editingNotes") ?? "").trim() || null;
  if (!title.trim()) return { error: "Give the task a title." };
  if (!projectId) {
    return { error: clientId ? "That client has no project yet. Add one with + New." : "Pick the client this task is for." };
  }
  // work goes down the levels: a Member adds their own, a Lead also for
  // the Members in their departments (lib/scope canAssign)
  const viewer = await getViewer();
  if (!viewer) return { error: "Your session has ended. Please sign in again." };
  if (assignedToId && assignedToId !== viewer.id) {
    const target = await prisma.user.findUnique({ where: { id: assignedToId }, select: { id: true, role: true, teamId: true, departments: { select: { id: true } } } });
    if (!target || !canAssign(viewer, { ...target, departmentIds: target.departments.map((d) => d.id) })) {
      return { error: viewer.role === "employee" ? "You can only add tasks for yourself." : "You can only give work to the Members in your departments." };
    }
  }
  const dueDateInput = String(formData.get("dueDate") ?? "").trim();
  const deliveryDateInput = String(formData.get("deliveryDate") ?? "").trim();
  const postDateInput = String(formData.get("postDate") ?? "").trim();
  const scheduledForInput = String(formData.get("scheduledFor") ?? "").trim();

  // unassigned is fine — someone picks it up later
  const assignee = assignedToId
    ? await prisma.user.findUnique({
        where: { id: assignedToId },
        select: { role: true, employment: true, team: { select: { slug: true } } },
      })
    : null;
  if (assignedToId && (!assignee || assignee.employment === "former")) {
    return { error: "That person is no longer on the team. Please choose someone else." };
  }
  // an editor's work is measured by its type, so it needs one
  const tagIds = formData.getAll("tagIds").map(String).filter(Boolean);
  // no Type: an admin task, internal, ticked off when done (placeTask)
  const internal = formData.get("internal") === "on" || (!tagIds.length && !formData.get("roleId"));
  if (assignee && editsVideos(assignee) && !tagIds.length) {
    return { error: TYPE_NEEDED };
  }
  // its kind of work decides how it moves and whose department it's in
  const { workflow, teamId } = await placeTask(tagIds, assignedToId || null, String(formData.get("roleId") ?? "") || undefined, title.trim());
  // a to-do (no Type) with nobody picked is its maker's own: on no board and
  // in nobody's My tasks it was made and never seen (Abhishek, 13 Nov 2026)
  const owner = assignedToId || (workflow === "todo" ? viewer.id : null);

  // kept as the person's step to undo (lib/undo), with the placeholder made
  // for it, when there was none of its kind left to fill
  const had = new Set((await prisma.projectAsset.findMany({ where: { projectId }, select: { id: true } })).map((a) => a.id));
  let extra: string | null = null;
  const task = await withUndo(
    (t) => [{ kind: "task" as const, id: t.id }, ...(extra ? [{ table: "ProjectAsset", id: extra }] : [])],
    async () => {
      const t = await prisma.task.create({
        // sortOrder: Date.now() puts new cards after every existing one (which
        // default to 0) without needing to query the column's current max
        data: {
          projectId,
          title: title.trim(),
          // when the assignee has to finish it by, not when it was created
          dueDate: dueDateInput ? new Date(dueDateInput) : null,
          // internal work never goes to the client, so it has no delivery day
          deliveryDate: deliveryDateInput && !internal ? new Date(deliveryDateInput) : null,
          // nor a day it goes live
          postDate: postDateInput && !internal ? new Date(postDateInput) : null,
          // hidden from the assigned editor until this date — see the schema comment
          scheduledFor: scheduledForInput ? new Date(scheduledForInput) : null,
          assignedToId: owner,
          rawLink,
          ...oneLink(given),
          referenceLink,
          editingNotes,
          sortOrder: Date.now(),
          internal,
          workflow,
          teamId,
          createdById: actor.id,
          tags: { connect: tagIds.map((id) => ({ id })) },
        },
        // status defaults to "queued"
      });
      await prisma.activityLog.create({ data: { actorId: actor.id, action: "created", entity: "Task", entityId: t.id } });
      // its project's placeholder of its kind (lib/deliverableLink)
      await linkDeliverables([t.id]);
      const slot = await prisma.projectAsset.findUnique({ where: { taskId: t.id }, select: { id: true } });
      if (slot && !had.has(slot.id)) extra = slot.id;
      return t;
    },
    { label: `Added "${title.trim()}"` },
  );

  // Mirror it into Notion's Editing Queue, for the people whose work lives
  // there. Deliberately not awaited for correctness: if Notion is slow or
  // down, the task is still created here and the next sync picks it up as
  // unmirrored — creating a task must never depend on someone else's API.
  if (workflow === "video" && assignee && pushesToNotion({ role: assignee.role, teamSlug: assignee.team?.slug ?? null })) {
    await createInNotion(task.id).catch(() => {});
  }

  revalidatePath("/board");
  return { success: true };
}

// A task's workflow and department, from its kind of work: the first kind
// that has them, else the assignee's department (or Production, where the
// editing queue lives). With no Type picked it's an admin task, a to-do,
// whatever queue it was added from (Abhishek, 20 Oct 2026), so it never
// sits on the Production board. Exported for My tasks, which adds client work too.
export async function placeTask(tagIds: string[], assignedToId: string | null, roleId?: string, title = ""): Promise<{ workflow: Workflow; teamId: string | null }> {
  const [tags, assignee, production, role, kinds] = await Promise.all([
    tagIds.length ? prisma.taskTag.findMany({ where: { id: { in: tagIds } }, select: { workflow: true, teamId: true, sortOrder: true }, orderBy: { sortOrder: "asc" } }) : [],
    assignedToId ? prisma.user.findUnique({ where: { id: assignedToId }, select: { teamId: true, departments: { select: { id: true } } } }) : null,
    prisma.team.findUnique({ where: { slug: "production" }, select: { id: true } }),
    // a role picked with no kind of work of its own
    roleId ? prisma.jobTitle.findUnique({ where: { id: roleId }, select: { workflow: true, teamId: true } }) : null,
    // neither picked: the kinds of work, for one its title names
    !tagIds.length && !roleId && title ? prisma.taskTag.findMany({ select: { name: true, workflow: true, teamId: true } }) : [],
  ]);
  // no kind of work: the words in its title say where it belongs (a draw, the person's own)
  const fromWords = title ? await departmentFromWords(title, [assignee?.teamId, ...(assignee?.departments ?? []).map((d) => d.id)].filter((x): x is string => !!x)) : null;
  const typed = tags[0] ?? role;
  const kind = typed ?? kindInTitle(title, kinds);
  return { workflow: typed ? workflowOf(typed.workflow) : "todo", teamId: kind?.teamId ?? fromWords ?? assignee?.teamId ?? production?.id ?? null };
}

// Work other than video has one link, whatever it's a link to: kept as its
// review link when it's Frame.io's, which is never a final file
const oneLink = (link: string | null) => (!link ? {} : finalLink(link) ? { driveLink: link } : { frameioLink: link });

type StatusChangeExtras = { frameioLink?: string; driveLink?: string; reviewNotes?: string; sortOrder?: number; grade?: string; revisionId?: string };

// Returns {error} instead of throwing — moveTask/reorderTask are called
// directly from client code (not a <form action>), and a thrown Server
// Action error gets its message redacted to a generic "Minified React
// error #441" digest in production (Next.js only preserves the message
// for an error a form action returns, not one it throws). Same reason
// createTask/updateTask were converted earlier.
async function changeStatus(taskId: string, to: TaskStatus, extras: StatusChangeExtras, ticked = false): Promise<TaskFormState> {
  try {
    const actor = await sessionActor();
    if (!actor) return { error: "Your session has ended. Please sign in again." };
    const actingUserId = actor.id;
    const actingRole = effectiveRole(actor) as Role;
    let frameioLink = extras.frameioLink ? requireLinkOrNull(extras.frameioLink, "Frame.io link") : null;
    let driveLink = extras.driveLink ? requireLinkOrNull(extras.driveLink, "Drive link") : null;

    const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    const video = workflowOf(task.workflow) === "video";
    if (!video && driveLink && !finalLink(driveLink)) [frameioLink, driveLink] = [driveLink, null];
    // whoever was added to it moves it as its assignee does
    const isAssignee = task.assignedToId === actingUserId || (await prisma.taskShare.count({ where: { taskId, userId: actingUserId } })) > 0;

    if (!canTransition(task.status, to, { role: actingRole, isAssignee }, task.workflow)) {
      return { error: "You can't move this task to that stage." };
    }
    // Level 1 and 2 ticking off their own task (Home, My tasks): no grade
    // asked for (Abhishek, 21 Oct 2026). Editors' work still needs one, on the Board.
    const ownTick = ticked && actingRole !== "employee" && isAssignee;

    // hard rule, not just a UI nicety: a task can't be marked delivered
    // without a Drive link on record — enforced here so it holds regardless
    // of which UI path (button, dropdown, tick, or a future API caller)
    // triggers it. A tick too (Abhishek, 28 Nov 2026): ticked without one,
    // its project's file showed as delivered with nothing in it. Internal
    // work isn't delivered to anyone, so it's done without one.
    if (video && !task.internal && to === "delivered_and_uploaded" && !driveLink && !task.driveLink) {
      return {
        error: "Add a Drive link before marking this delivered.",
        ...(ticked ? { needsDriveLink: { toClient: !["sent_for_client_approval", "final_export_ready"].includes(task.status), frameioLink: task.frameioLink } } : {}),
      };
    }
    // same rule for review: nobody, internal or client, can review a cut
    // there's no link to (a design's is its final or Drive link)
    const toReview = workflowOf(task.workflow) !== "todo" && (to === "sent_for_approval" || to === "sent_for_client_approval");
    if (toReview && !frameioLink && !task.frameioLink && (video || (!driveLink && !task.driveLink))) {
      return { error: `Add the ${video ? "Frame.io" : "final or Drive"} link before sending this for approval.` };
    }
    // and a video ready for delivery (Abhishek, 10 Dec 2026): moved there
    // straight from Editing, it had none, and its delivery found nothing on Frame.io
    if (video && to === "final_export_ready" && !frameioLink && !task.frameioLink) {
      return { error: "Add the Frame.io link before moving this to Final export ready." };
    }
    // the client's changes (Abhishek, 4 Dec 2026): what went to them stays
    // done, and a new task revises it, with its file and Frame.io link
    if (task.status === "sent_for_client_approval" && to === "revision_requested") {
      const made = await reviseTask(taskId, { notes: extras.reviewNotes?.trim() || null, actorId: actingUserId, newId: extras.revisionId });
      if (!made) return { error: "This has been revised already." };
      revalidatePath("/board");
      return { success: true };
    }
    // the quality inspection grades a video on first review: the first time
    // core moves it on from Sent for approval (lib/videoScore.ts)
    const grading = needsGrade(task, to, actingRole) && !ownTick;
    const grade = grading ? extras.grade : undefined;
    if (grading && !isLetter(grade)) return { error: "Grade the video first: S, A+, A, B, C or D." };

    await prisma.task.update({
      where: { id: taskId },
      data: {
        status: to,
        // the first time it reaches the client is the editor's deadline met
        handedOffAt: handedOffStamp(task.handedOffAt, to),
        ...(extras.sortOrder !== undefined ? { sortOrder: extras.sortOrder } : {}),
        ...(frameioLink ? { frameioLink } : {}),
        ...(driveLink ? { driveLink } : {}),
        ...(to === "revision_requested"
          ? { reviewedById: actingUserId, reviewNotes: extras.reviewNotes ?? null, revisionCount: { increment: 1 } }
          : {}),
        ...(grade ? { inspectionGrade: grade, inspectedAt: new Date(), inspectedById: actingUserId } : {}),
      },
    });
    // the record the calendar view reads — "this task had activity today"
    await prisma.activityLog.create({
      data: { actorId: actingUserId, action: stageChangeAction(task.status, to), entity: "Task", entityId: taskId },
    });
    // the move (and any grade) changes its scores; a failure here never undoes the move
    await refreshVideoScores([taskId]).catch(() => {});
    // delivered: its Drive link fills its placeholder (lib/deliverableLink)
    await linkDeliverables([taskId], { delivering: to === "delivered_and_uploaded" });
    revalidatePath("/board");
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't update status." };
  }
}

// called directly (not via a form) — both the StatusSelect dropdown and
// dragging a card call this exact same function, so they behave identically
export async function moveTask(taskId: string, to: TaskStatus, extras: StatusChangeExtras = {}): Promise<TaskFormState> {
  // a revision it may make (changeStatus), named ahead so undo takes it away too
  const revisionId = randomUUID();
  return withUndo([{ kind: "task", id: taskId }, { kind: "task", id: revisionId }], () => changeStatus(taskId, to, { ...extras, revisionId }));
}

// the tick on Home and My tasks: done (Delivered) in one tap
// (with the final Drive link, when the tick had to ask for it)
export async function tickTask(taskId: string, driveLink?: string): Promise<TaskFormState> {
  return tick(taskId, "delivered_and_uploaded", driveLink ? { driveLink } : {});
}

// the tick on one only sent to the client so far (Abhishek, 28 Nov 2026):
// Sent for client approval with its Frame.io link, done on their own list
// (4 Dec 2026, lib/workflow OWN_DONE) until the client's changes bring it
// back as Revision requested
export async function tickToClient(taskId: string, frameioLink: string): Promise<TaskFormState> {
  return tick(taskId, "sent_for_client_approval", { frameioLink });
}

// either tick, counted for the day before in its 3 PM grace (lib/taskTrack);
// a failure there never undoes the tick
async function tick(taskId: string, to: TaskStatus, extras: StatusChangeExtras): Promise<TaskFormState> {
  return withUndo([{ kind: "task", id: taskId }], async () => {
    const started = new Date();
    const res = await changeStatus(taskId, to, extras, true);
    if (res.success) await countTickInGrace(taskId, started).catch((err) => console.error("tick: day before not kept", err));
    return res;
  });
}

// pure manual reordering within a column — no status change, no workflow
// permission check, since this is just "where does this card sit" and
// doesn't touch anything the workflow rules care about
export async function reorderTask(taskId: string, sortOrder: number): Promise<TaskFormState> {
  try {
    // ops arrange anything; an editor only their own cards
    const actor = await sessionActor();
    if (!actor) return { error: "Your session has ended. Please sign in again." };
    const where = actor.role === "employee" ? { id: taskId, OR: [{ assignedToId: actor.id }, { shares: { some: { userId: actor.id } } }] } : { id: taskId };
    const { count } = await prisma.task.updateMany({ where, data: { sortOrder } });
    if (count === 0) return { error: "You can only move your own tasks." };
    revalidatePath("/board");
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't reorder that task." };
  }
}

// editing details (title/editor/links) — admin & core have full rights to
// tweak everything. Editors get exactly one field here: the link their
// own task was handed in with (everything else — title, assignee, raw footage,
// editing notes — is ops' input, not theirs to change; they drive status,
// not task details).
// kept as the person's step to undo (lib/undo)
export async function updateTask(prev: TaskFormState, formData: FormData): Promise<TaskFormState> {
  return withUndo([{ kind: "task", id: String(formData.get("taskId")) }], () => saveTask(prev, formData));
}

async function saveTask(_prev: TaskFormState, formData: FormData): Promise<TaskFormState> {
  const taskId = String(formData.get("taskId"));
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };

  if (actor.role === "employee") {
    const actingUserId = actor.id;
    // An editor's one editable field is the link it was handed in with (a
    // video's Frame.io link, anything else's final one), and only while
    // the task is waiting on review. A save without that field (the link
    // wasn't opened for editing) changes nothing — it used to clear it.
    const field = (["frameioLink", "driveLink"] as const).find((f) => formData.has(f));
    if (!field) return { success: true };
    let link: string | null;
    try {
      link = requireLinkOrNull(String(formData.get(field) ?? ""), field === "driveLink" ? "Final link" : "Frame.io link");
    } catch (err) {
      return { error: err instanceof Error ? err.message : "That link isn't valid." };
    }
    // an editor can only touch a task actually assigned to them
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    if (!task || task.assignedToId !== actingUserId) {
      return { error: "You can only edit your own tasks." };
    }
    if (task.status !== "sent_for_approval") {
      return { error: "The link can only be changed while the task is waiting for review." };
    }
    if (field === "driveLink" && workflowOf(task.workflow) === "video") return { error: "You can only change this task's Frame.io link." };
    await prisma.task.update({ where: { id: taskId }, data: field === "driveLink" && link ? oneLink(link) : { [field]: link } });
    revalidatePath("/board");
    return { success: true };
  }

  const title = String(formData.get("title") ?? "").trim();
  const projectId = String(formData.get("projectId") ?? "") || undefined;
  const assignedToId = String(formData.get("assignedToId") ?? "") || null;
  // a Lead edits the work they can see, and hands it only down the levels
  const viewer = await getViewer();
  if (!viewer) return { error: "Your session has ended. Please sign in again." };
  const current = await prisma.task.findFirst({ where: { AND: [{ id: taskId }, assigneeWhere(viewer)] }, select: { assignedToId: true, status: true, dueDate: true, strikes: true, driveLink: true, title: true, projectId: true } });
  if (!current) return { error: "You can't change this task." };
  if (assignedToId && assignedToId !== current.assignedToId && assignedToId !== viewer.id) {
    const target = await prisma.user.findUnique({ where: { id: assignedToId }, select: { id: true, role: true, teamId: true, departments: { select: { id: true } } } });
    if (!target || !canAssign(viewer, { ...target, departmentIds: target.departments.map((d) => d.id) })) {
      return { error: "You can only give work to the Members in your departments." };
    }
  }
  // nothing new goes to someone who's left; a task already on them can
  // still be saved without being handed to anyone else
  if (
    assignedToId &&
    (await prisma.user.findFirst({
      where: { id: assignedToId, employment: "former", tasksAssigned: { none: { id: taskId } } },
      select: { id: true },
    }))
  ) {
    return { error: "That person is no longer on the team. Please choose someone else." };
  }
  // .has() rather than .get() so "field wasn't in the form" (leave it
  // untouched) stays distinct from "field was shown and cleared" (null it).
  let rawLink: string | null;
  let frameioLink: string | null | undefined;
  let driveLink: string | null | undefined;
  try {
    rawLink = requireLinkOrNull(String(formData.get("rawLink") ?? ""), "Raw footage link");
    frameioLink = formData.has("frameioLink")
      ? requireLinkOrNull(String(formData.get("frameioLink") ?? ""), "Frame.io link")
      : undefined;
    driveLink = formData.has("driveLink")
      ? requireLinkOrNull(String(formData.get("driveLink") ?? ""), "Drive link")
      : undefined;
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That link isn't valid." };
  }
  const editingNotes = String(formData.get("editingNotes") ?? "").trim() || null;
  if (!title) return { error: "Please give the task a title." };

  // reference/asset links only get an input when the task already has one
  // (they arrive from Notion), so the same has()-not-get() rule applies:
  // absent means "leave it alone", present-but-empty means "clear it".
  let referenceLink: string | null | undefined;
  let assetLink: string | null | undefined;
  try {
    referenceLink = formData.has("referenceLink")
      ? requireLinkOrNull(String(formData.get("referenceLink") ?? ""), "Reference link")
      : undefined;
    assetLink = formData.has("assetLink")
      ? requireLinkOrNull(String(formData.get("assetLink") ?? ""), "Assets link")
      : undefined;
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That link isn't valid." };
  }

  // tagIds arrives as one entry per checked tag; `set` replaces the whole
  // list, so unchecking really does remove. The hidden "tagsPresent" marker
  // distinguishes "the form had no tag section" from "every tag unchecked".
  const tagIds = formData.getAll("tagIds").map(String).filter(Boolean);
  // no Type: an admin task, internal (placeTask)
  const internal = formData.get("internal") === "on" || !tagIds.length;

  // yyyy-mm-dd or empty (cleared); absent means the form didn't show it
  const day = (name: string): Date | null | undefined => {
    if (!formData.has(name)) return undefined;
    const v = String(formData.get(name) ?? "").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v) : null;
  };
  const dueDate = day("dueDate");
  const deliveryDate = day("deliveryDate");
  const postDate = day("postDate");
  const scheduledFor = day("scheduledFor");

  // an editor's work is measured by its type, so it needs one
  const assignee = assignedToId ? await prisma.user.findUnique({ where: { id: assignedToId }, select: { role: true, team: { select: { slug: true } } } }) : null;
  if (assignee && editsVideos(assignee)) {
    const typed = formData.has("tagsPresent") ? tagIds.length > 0 : (await prisma.task.count({ where: { id: taskId, tags: { some: {} } } })) > 0;
    if (!typed) return { error: TYPE_NEEDED };
  }

  // a completion date that moves needs a reason, and the move is kept
  const dateReason = String(formData.get("dateReason") ?? "").trim();
  const moved = dueDate !== undefined && !!current.dueDate && (dueDate?.getTime() ?? null) !== current.dueDate.getTime();
  if (moved && !dateReason) return { error: "Say why the due date is moving." };

  // a new kind of work can change how it moves, if its stage fits the new one
  const placed = formData.has("tagsPresent") ? await placeTask(tagIds, assignedToId) : null;
  const replace = placed && WORKFLOW_STAGES[placed.workflow].includes(current.status) ? placed : placed && { teamId: placed.teamId };

  await prisma.task.update({
    where: { id: taskId },
    data: {
      title,
      projectId,
      assignedToId,
      ...(replace ?? {}),
      rawLink,
      editingNotes,
      ...(frameioLink !== undefined ? { frameioLink } : {}),
      ...(driveLink !== undefined ? { driveLink } : {}),
      ...(referenceLink !== undefined ? { referenceLink } : {}),
      ...(assetLink !== undefined ? { assetLink } : {}),
      ...(dueDate !== undefined ? { dueDate } : {}),
      ...(deliveryDate !== undefined ? { deliveryDate } : {}),
      ...(postDate !== undefined ? { postDate } : {}),
      ...(scheduledFor !== undefined ? { scheduledFor } : {}),
      // a department picked by hand
      ...(formData.get("teamId") ? { teamId: String(formData.get("teamId")) } : {}),
      // internal work never goes to the client, so it loses any delivery day
      ...(formData.has("tagsPresent")
        ? { tags: { set: tagIds.map((id) => ({ id })) }, internal, ...(internal ? { deliveryDate: null, postDate: null } : {}) }
        : {}),
    },
  });
  if (moved) await recordDateChange({ kind: "task", id: taskId }, current.dueDate, dueDate ?? null, dateReason, viewer.id, current.strikes);
  // renamed in the same project, the placeholder it fills takes the new name
  // too: they're one piece of work under one name (lib/deliverableLink)
  if (title !== current.title && projectId === current.projectId) await prisma.projectAsset.updateMany({ where: { taskId }, data: { name: title } });
  // a new project, kind or Drive link: its placeholder follows (lib/deliverableLink)
  await linkDeliverables([taskId], { delivering: driveLink !== undefined && driveLink !== current.driveLink, oldLink: current.driveLink });
  revalidatePath("/board");
  revalidatePath("/clients");
  return { success: true };
}

// Ops adding a kind of work that wasn't in the seed list. It lands on the
// creator's own team, so a Sales tag stays in Sales. New tags default to
// client-facing — the common case — and can be flipped later.
export async function createTaskTag(name: string): Promise<{ error?: string; tag?: { id: string; name: string; clientFacing: boolean; group: string | null; workflow: string } }> {
  const user = await requireOps();
  if (!user) return { error: "Only the operations team can add a tag." };
  const trimmed = name.trim();
  if (!trimmed) return { error: "Give the tag a name." };

  const existing = await prisma.taskTag.findFirst({ where: { name: { equals: trimmed, mode: "insensitive" } } });
  if (existing) return { error: `"${existing.name}" already exists.` };

  const last = await prisma.taskTag.findFirst({ orderBy: { sortOrder: "desc" } });
  const tag = await withUndo(
    (t) => [{ table: "TaskTag", id: t.id }],
    () =>
      prisma.taskTag.create({
        data: { name: trimmed, teamId: user.teamId, sortOrder: (last?.sortOrder ?? 0) + 1 },
        include: { team: { select: { name: true } } },
      }),
  );
  revalidatePath("/board");
  revalidatePath("/my-tasks");
  return { tag: { id: tag.id, name: tag.name, clientFacing: tag.clientFacing, group: tag.team?.name ?? null, workflow: tag.workflow } };
}

// A core member curates their own team's vocabulary; admin curates anyone's.
// The tag is detached from whatever already carries it rather than blocking
// the delete — the tasks themselves are the record, the label is just how
// they're grouped.
export async function deleteTaskTag(tagId: string): Promise<{ error?: string }> {
  const user = await getViewer();
  if (!user || !setsUp(user)) return { error: "Only Level 1 and Admin & Technical's Level 2 can delete a kind of work." };

  const tag = await prisma.taskTag.findUnique({ where: { id: tagId }, select: { teamId: true } });
  if (!tag) return { error: "That tag is already gone." };
  const viewer = await getViewer();
  if (!viewer || !canEditTag(viewer, tag)) {
    return { error: "That tag belongs to another team." };
  }

  // the tasks and files it was on get it back with an undo
  await withUndo([{ table: "TaskTag", id: tagId }], () => prisma.taskTag.delete({ where: { id: tagId } }));
  revalidatePath("/board");
  revalidatePath("/my-tasks");
  return {};
}

// Deleting is for good: nothing is kept (lib/taskTrack.ts)
export async function deleteTask(taskId: string): Promise<{ error?: string }> {
  const actor = await getViewer();
  if (!actor || actor.role === "employee") return { error: "Only Level 1 and 2 can delete client tasks." };
  if (!(await prisma.task.count({ where: { AND: [{ id: taskId }, assigneeWhere(actor)] } }))) return { error: "You can't delete this task." };
  await withUndo([{ kind: "task", id: taskId }], () => deleteForGood({ kind: "task", id: taskId }));
  revalidatePath("/board");
  revalidatePath("/team-work");
  return {};
}

// Several at once, from the list view's selection. Same bar as deleting one
// (admin/core), and one query rather than one per task — picking ten rows
// and deleting them one at a time is exactly what the selection is for.
export async function deleteTasks(taskIds: string[]): Promise<{ deleted?: number; error?: string }> {
  const actor = await getViewer();
  if (!actor || actor.role === "employee") return { error: "Only Level 1 and 2 can delete client tasks." };
  const ids = (await prisma.task.findMany({ where: { AND: [{ id: { in: taskIds.filter(Boolean) } }, assigneeWhere(actor)] }, select: { id: true } })).map((t) => t.id);
  await withUndo(
    ids.map((id) => ({ kind: "task" as const, id })),
    async () => {
      for (const id of ids) await deleteForGood({ kind: "task", id });
    },
  );
  revalidatePath("/board");
  revalidatePath("/team-work");
  return { deleted: ids.length };
}

// Permanently wipes a task and everything referencing it — for cleaning
// dummy/test rows out of History, not something ops reaches for on real
// client work (that's what deleteTask above is for, and it's reversible in
// spirit since the task is still "real"; this one leaves nothing behind).
// Admin and Abhishek only, checked against the signed-in session. Either
// kind of task: someone's own work ("internal") has nothing hanging off it
// but its tags, which go with it.
// From History: a finished task, deleted for good
export async function deleteTaskPermanently(taskId: string, kind: "client" | "internal"): Promise<{ error?: string }> {
  const user = await getViewer();
  if (!user || !isAbhishekOrAdmin(user)) return { error: "Only Level 1 can delete a finished task." };
  const ref = { kind: kind === "internal" ? ("work" as const) : ("task" as const), id: taskId };
  await withUndo([ref], () => deleteForGood(ref));
  revalidatePath("/team-work");
  revalidatePath("/team");
  return {};
}

// Their Notion "Status" options, verified directly against the database
// schema — nearly identical to our own TaskStatus, just Notion's own
// display casing/spacing.
// Notion's authority stops at "Sent for Client Approval". Everything past
// that — the client's verdict, the final export, the delivery — happens
// here, and the Notion row is abandoned at whatever the editor last set it
// to. So a row further along than this is not news about that task; it's a
// stale column, and taking it would drag finished work back onto the board.
const NOTION_LAST_STAGE: TaskStatus = "sent_for_client_approval";
const fromNotionAllowed = (status: TaskStatus) =>
  ALL_STATUSES.indexOf(status) <= ALL_STATUSES.indexOf(NOTION_LAST_STAGE);

const NOTION_STATUS_MAP: Record<string, TaskStatus> = {
  queued: "queued",
  editing: "editing",
  "sent for approval": "sent_for_approval",
  // "Sent for Client Approval" is its own stage: past our internal review,
  // now waiting on the client. It used to be folded into Final export ready
  // for want of a column — it has one of its own now.
  "sent for client approval": "sent_for_client_approval",
  "revision requested": "revision_requested",
  // every column Notion has, onto the column of the same name here — a row
  // sitting in "Final export ready" there belongs in that column here, not
  // filed away in History as though it had shipped
  "final export ready": "final_export_ready",
  "delivered and uploaded": "delivered_and_uploaded",
};

// Notion has one "Exported Link" column that holds different things at
// different stages: a Frame.io review link while the cut is under review,
// and the final Google Drive link once it's delivered. Filing all of them
// as frameioLink (what this used to do) meant a delivered task's Drive
// link showed up labelled "Frame.io" and the Drive field stayed empty.
// Route by what the URL actually is, and never clear the other field —
// both are real, they just arrive at different times.
function routeExportedLink(url: string | null): { frameioLink?: string; driveLink?: string } {
  if (!url) return {};
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (host.includes("drive.google.com") || host.includes("docs.google.com")) return { driveLink: url };
  return { frameioLink: url };
}

// The Notion "Editor" person is tied to their own Notion account name,
// which may be a first name only ("Sparsh") or full name ("Narendra
// Mehta") — exact match first, first-name fallback second.
function matchEditor<T extends { name: string }>(personName: string, editors: T[]): T | undefined {
  const p = personName.trim().toLowerCase();
  return (
    editors.find((e) => e.name.toLowerCase() === p) ??
    editors.find((e) => e.name.toLowerCase().startsWith(p) || p.startsWith(e.name.toLowerCase().split(" ")[0]))
  );
}

// Temporary — manual, admin-triggered pull from Notion while the team is
// still creating tasks there during the transition. Never automatic (no
// cron, no webhook): only runs when this is called from the button.
// Remove this whole function, lib/notion.ts, the button, and the
// notionPageId column together once Notion is retired.
export type NotionSyncResult = {
  created: number;
  updated: number;
  // rows sent *up* to Notion — created there, or had their status and links
  // refreshed because this app owns them
  pushed: number;
  skipped: number;
  skippedReasons: string[];
  error?: string;
};

// Notion → here. Every row it can match is written onto our task, so what
// Notion says wins; our own values go the other way with pushToNotion.
export async function syncFromNotion(): Promise<NotionSyncResult> {
  const sessionUserId = await getSessionUserId();
  const user = sessionUserId ? await prisma.user.findUnique({ where: { id: sessionUserId } }) : null;
  if (!user || !isAbhishekOrAdmin(user)) {
    return { created: 0, updated: 0, pushed: 0, skipped: 0, skippedReasons: [], error: "Only Abhishek or an admin can sync Notion." };
  }

  try {
    const [rows, editors, clients] = await Promise.all([
      fetchTaskRows(),
      // someone who has left can't be handed a task, even by Notion
      prisma.user.findMany({ where: { role: "employee", employment: { not: "former" } } }),
      prisma.client.findMany({ include: { projects: true } }),
    ]);

    // one query for every already-imported row instead of one round-trip
    // per row — with the sync scoped to just today, rows is small, but no
    // reason to make it N queries when it's this easy to make it one
    const mirrored = await prisma.task.findMany({
      where: { notionPageId: { in: rows.map((r) => r.id) } },
      select: { id: true, notionPageId: true, status: true, handedOffAt: true, deliverable: { select: { id: true } } },
    });
    // a task that fills a placeholder goes by the placeholder's name, not
    // Notion's (lib/deliverableLink), so a sync leaves its title alone
    const named = new Set(mirrored.filter((t) => t.deliverable).map((t) => t.id));
    const statusById = new Map(mirrored.map((t) => [t.id, t.status]));
    const handedOffById = new Map(mirrored.map((t) => [t.id, t.handedOffAt]));
    const existingByNotionId = new Map(mirrored.map((t) => [t.notionPageId, t.id]));

    // Which of those the team has since moved themselves. Notion's column is
    // where a task comes *in*; once someone here has moved it, this board is
    // where that task's stage lives and a sync no longer overwrites it.
    // Without this, an editor who stops updating Notion once they've exported
    // (which is what they do) drags the task back to "Final export ready"
    // every sync — including out of History, days after it was delivered.
    const stageLogs = await prisma.activityLog.findMany({
      where: { entity: "Task", entityId: { in: mirrored.map((t) => t.id) }, action: { contains: "→" } },
      select: { entityId: true, action: true },
    });
    const byHand = new Set<string>();
    for (const [id, actions] of Object.entries(
      stageLogs.reduce<Record<string, string[]>>((acc, l) => {
        (acc[l.entityId] ??= []).push(l.action);
        return acc;
      }, {})
    )) {
      if (movedByHand(actions)) byHand.add(id);
    }

    let created = 0;
    let updated = 0;
    // every task this sync made, or moved to another stage
    const synced: string[] = [];
    let skipped = 0;
    // grouped, not one line per row: with a few hundred rows in that
    // database, "couldn't match a client" 28 times is noise, and the one
    // line that says which 28 is what anyone acts on
    const skips = new Map<string, string[]>();
    const skip = (reason: string, title: string) => {
      skipped++;
      skips.set(reason, [...(skips.get(reason) ?? []), title]);
    };

    for (const row of rows) {
      const title = getTitleText(row.properties);
      if (!title) {
        skip("with no title in Notion", "(untitled)");
        continue;
      }

      const client = matchClient(title, clients);
      const project = client?.projects[0];
      if (!project) {
        skip("need a client that doesn't exist here yet", title);
        continue;
      }

      // no Editor set in Notion is normal — plenty of rows are queued
      // before anyone picks them up. The task still belongs on the board,
      // unassigned, rather than vanishing because of a blank column.
      const editorName = getFirstPersonName(row.properties, "Editor");
      const editor = editorName ? matchEditor(editorName, editors) : undefined;

      const statusName = getStatusName(row.properties);
      const status = statusName ? NOTION_STATUS_MAP[statusName.toLowerCase()] : undefined;
      const sharedData = {
        title,
        status: status ?? "queued",
        // only overwrite who it's assigned to when Notion actually names
        // someone — a blank column there shouldn't unassign work that was
        // handed out here
        ...(editor ? { assignedToId: editor.id } : {}),
        rawLink: getUrl(row.properties, "Raw Links"),
        referenceLink: getUrl(row.properties, "Reference "),
        assetLink: getUrl(row.properties, "Assets"),
        ...routeExportedLink(getUrl(row.properties, "Exported Link")),
      };

      // already tracked. The title and links always come across — Notion is
      // where the editor keeps them. The stage and who it's assigned to only
      // come across while nobody here has moved the task: after that this
      // board is where its stage lives, and a stale Notion column (an editor
      // who exported and never touched the row again) must not drag it
      // backwards, least of all out of History.
      const existingId = existingByNotionId.get(row.id);
      if (existingId) {
        // the board owns it once someone here has moved it, and Notion
        // never speaks for a stage past its own last one
        const ours = byHand.has(existingId) || !fromNotionAllowed(sharedData.status);
        const { status: notionStatus, assignedToId, title: notionTitle, ...links } = sharedData;
        const rest = named.has(existingId) ? links : { ...links, title: notionTitle };
        await prisma.task.update({
          where: { id: existingId },
          data: ours
            ? rest
            : {
                ...rest,
                status: notionStatus,
                // stamped with when the row changed in Notion, not when this
                // sync happened to notice — a sync a day later would
                // otherwise make an editor who sent it on time look late
                handedOffAt: handedOffStamp(
                  handedOffById.get(existingId) ?? null,
                  notionStatus,
                  row.last_edited_time ? new Date(row.last_edited_time) : new Date()
                ),
                ...(assignedToId ? { assignedToId } : {}),
              },
        });
        // a stage change made in Notion goes in the log like any other, so
        // History and the editor export see it — marked as Notion's, so a
        // later sync can still tell it apart from the team's own moves
        const before = statusById.get(existingId);
        if (!ours && before && before !== notionStatus) {
          await prisma.activityLog.create({
            data: {
              actorId: user.id,
              action: stageChangeAction(before, notionStatus, true),
              entity: "Task",
              entityId: existingId,
            },
          });
        }
        if (!ours && before !== notionStatus) synced.push(existingId);
        updated++;
        continue;
      }

      // not tracked here yet. A row still moving through Notion's half of
      // the pipeline comes onto the board in the column its status names,
      // whatever day it was queued — that's the whole point of the button.
      // A row already past that is work this app never handled: importing
      // it would land finished videos straight into History as though we'd
      // just shipped them.
      if (!fromNotionAllowed(sharedData.status)) {
        skip(`already past ${STAGE[NOTION_LAST_STAGE].label} in Notion`, title);
        continue;
      }

      const queuedOn = getDate(row.properties, "Editor Queu Date");
      const importedAt = new Date();
      const made = await prisma.task.create({
        select: { id: true },
        data: {
          ...sharedData,
          // Already with the client when it arrived: nobody saw it get there,
          // so it's stamped with the same instant as its creation, which is
          // how lib/due's handoffUnknown tells it apart from a real handoff.
          createdAt: importedAt,
          handedOffAt: handedOffStamp(null, sharedData.status, importedAt),
          projectId: project.id,
          dueDate: queuedOn ?? new Date(),
          // newest at the top of its column, same as the board's own order
          sortOrder: queuedOn?.getTime() ?? Date.now(),
          notionPageId: row.id,
        },
      });
      synced.push(made.id);
      created++;
    }
    // what came from Notion finds its placeholders too (lib/deliverableLink)
    await linkDeliverables(synced);

    const skippedReasons = [...skips].map(([reason, titles]) => {
      const shown = titles.slice(0, 4).join(", ");
      return `${titles.length} ${reason}: ${shown}${titles.length > 4 ? `, and ${titles.length - 4} more` : ""}`;
    });

    if (created > 0 || updated > 0) revalidatePath("/board");
    return { created, updated, pushed: 0, skipped, skippedReasons };
  } catch (err) {
    return {
      created: 0,
      updated: 0,
      pushed: 0,
      skipped: 0,
      skippedReasons: [],
      error: err instanceof Error ? err.message : "Notion sync failed.",
    };
  }
}

// polled by ApprovalWatcher independent of whatever workspace page is
// actually showing — an editor camped on History or Calendar should still
// get told the moment one of their tasks is delivered, not only when
// they happen to be looking at the Board
// Always the signed-in person's own tasks — never whoever the caller names.
// Here → Notion: every editing-queue task we hold, written onto its row's
// fields — the page updated if it already has one, created if it doesn't.
// The mirror image of syncFromNotion above; nothing comes down.
export async function pushToNotion(): Promise<NotionSyncResult> {
  const sessionUserId = await getSessionUserId();
  const user = sessionUserId ? await prisma.user.findUnique({ where: { id: sessionUserId } }) : null;
  if (!user || !isAbhishekOrAdmin(user)) {
    return { created: 0, updated: 0, pushed: 0, skipped: 0, skippedReasons: [], error: "Only Abhishek or an admin can push to Notion." };
  }

  try {
    const tasks = await prisma.task.findMany({
      where: {
        OR: [
          // a row already in the queue is kept current whatever stage it's
          // reached, delivered included — that's how Notion learns the work
          // shipped. Leaving delivered tasks out is what left its rows stuck
          // at "Final export ready" months after the client had the file.
          { notionPageId: { not: null } },
          // and anything still live that belongs there but isn't yet: the
          // same people as pushesToNotion — Production and Client success
          { status: { in: ACTIVE_STATUSES }, workflow: "video", assignedTo: { team: { slug: { in: ["production", "client-services"] } } } },
        ],
      },
      select: { id: true, title: true, notionPageId: true },
      orderBy: { createdAt: "asc" },
      take: 400,
    });

    let created = 0;
    let pushed = 0;
    const skippedReasons: string[] = [];

    for (const t of tasks) {
      const res = t.notionPageId ? await updateInNotion(t.id) : await createInNotion(t.id);
      if (res.error) skippedReasons.push(`"${t.title}": ${res.error}`);
      else if (t.notionPageId) pushed++;
      else created++;
    }

    if (created > 0) revalidatePath("/board"); // new rows now carry a Notion id
    return { created, updated: 0, pushed, skipped: skippedReasons.length, skippedReasons: skippedReasons.slice(0, 20) };
  } catch (err) {
    return {
      created: 0,
      updated: 0,
      pushed: 0,
      skipped: 0,
      skippedReasons: [],
      error: err instanceof Error ? err.message : "Couldn't push to Notion.",
    };
  }
}

// on-demand, not preloaded onto every task in a board fetch — most cards'
// trails never get opened, so fetching all of them up front would be pure
// waste. The "created" row (always first, since logs are oldest-first) is
// exactly "assigned on this date by this person" — no separate field needed.
export async function getTaskActivity(taskId: string) {
  if (!(await getSessionUserId())) return [];
  const logs = await prisma.activityLog.findMany({
    where: { entity: "Task", entityId: taskId },
    include: { actor: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return logs.map((log) => ({ createdAt: log.createdAt, action: log.action, actorName: log.actor.name }));
}

// ---- delivering a finished file ----
//
// When a task is marked delivered, the Drive link is usually pasted by hand
// because the team often re-renders at full quality rather than shipping
// what's on Frame.io. Sometimes the Frame.io original IS the final file, and
// then copying it across by hand is pure busywork — so this offers it, with
// the file's name and size on screen, and never does it unasked. The
// judgement about quality stays with the person delivering.

export type DeliverableFile = {
  id: string;
  name: string;
  size: number | null;
  ready: boolean;
  destination: string;
  // ticked to start with: every format of a single video. Several different
  // videos in one share are left to be picked.
  picked: boolean;
  // the delivery's link is a horizontal one's, when there is one
  vertical: boolean;
  // the same video, already in the folder as another piece (a wrong review link)
  elsewhere?: string;
};

// What's being delivered: a task, or a project's file (Abhishek, 1 Dec 2026),
// which is the task that fills it or, with none, the file itself.
export type FileRef = { task: string } | { file: string };

// its project, with the client's other projects (a Drive folder is matched
// to the right one) and how they're batched
const DELIVERY_PROJECT = {
  select: {
    id: true,
    name: true,
    type: true,
    createdAt: true,
    client: {
      select: {
        name: true,
        billingCadence: true,
        billingDayOfMonth: true,
        billingMilestoneCount: true,
        billingSizes: true,
        invoiceNames: true,
        projects: { where: SHOWN_PROJECT, select: { id: true, name: true, type: true, status: true, completedAt: true, createdAt: true, invoiceBatch: true } },
      },
    },
  },
} as const;

async function workOf(ref: FileRef) {
  const tags = { select: { name: true } } as const;
  const file = "file" in ref ? await prisma.projectAsset.findUnique({ where: { id: ref.file }, select: { name: true, contentType: true, link: true, taskId: true, tags, project: DELIVERY_PROJECT } }) : null;
  const taskId = "task" in ref ? ref.task : file?.taskId;
  const task = taskId ? await prisma.task.findUnique({ where: { id: taskId }, select: { title: true, originalTitle: true, frameioLink: true, tags, project: DELIVERY_PROJECT } }) : null;
  const work = task ?? file;
  if (!work) return null;
  const title = task?.title ?? file!.name;
  const originalTitle = task?.originalTitle ?? null;
  // a file says its own kind, unless it's "Other"
  const type = file && file.contentType !== "Misc." ? file.contentType : (kindsOf(work.tags.map((t) => t.name), originalTitle ?? title)[0] ?? null);
  // a file's own link can be its Frame.io one (some came from Notion)
  const own = file?.link && !finalLink(file.link) ? file.link : null;
  return { title, originalTitle, type, frameioLink: task?.frameioLink ?? own, project: (file ?? task!).project };
}

// What's on the other end of its review link, and where it would go.
// A trailer's other shape is looked for beside its share (lib/frameio); missing:
// the one still not found, so the prompt says only one format is going.
export async function frameioFilesFor(
  ref: FileRef
): Promise<{ files?: DeliverableFile[]; missing?: "vertical" | "horizontal"; error?: string }> {
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };

  const task = await workOf(ref);
  if (!task) return { error: "This task no longer exists." };
  if (!task.frameioLink) return { error: "This task has no Frame.io link." };
  if (!(await frameioConnected())) return { error: "Frame.io isn't connected yet. An admin can connect it under Integrations." };

  try {
    const shareId = await shareIdFrom(task.frameioLink);
    if (!shareId) return { error: "That Frame.io link doesn't lead to a share." };
    const trailer = /trailer/i.test(task.type ?? "");
    const files = await shareFiles(shareId, { otherFormat: trailer });
    if (files.length === 0) return { error: "That Frame.io share has no files in it." };

    // where each would go and what it would be called, found or to be made, without making anything
    const where = await deliveryFolder(task, true).catch(() => null);
    const destination = (f: FrameioFile) => (where ? `${where.path} / ${where.already(f)?.name ?? where.nameFor(f)}` : `Creative Exports / ${task.project.client.name} / ${task.project.name || task.project.type}`);
    const together = sameVideo(files);
    const shapes = new Set(files.filter((f) => f.width && f.height).map(isVertical));
    const missing = trailer && shapes.size === 1 ? (shapes.has(true) ? "horizontal" : "vertical") : undefined;
    return { files: files.map((f) => ({ id: f.id, name: f.name, size: f.size, ready: f.ready, destination: destination(f), picked: together, vertical: isVertical(f), elsewhere: where?.elsewhere(f)?.name })), missing };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't reach Frame.io." };
  }
}

// Where finished work goes in Drive (lib/drive exportFolder): its client and
// project, its kind of work, and the client's other projects so a folder is
// matched to the right one. preview: the path, making nothing.
async function deliveryFolder(task: NonNullable<Awaited<ReturnType<typeof workOf>>>, preview: boolean) {
  const { project, type } = task;
  const others = project.client.projects.filter((p) => p.id !== project.id).map((p) => p.name || p.type);
  // a new project's folder goes in its year, then its batch if the client batches (by month or by number)
  const c = project.client;
  const { year, batch } = driveBatchOf(
    project.id,
    { rule: { cadence: c.billingCadence, dayOfMonth: c.billingDayOfMonth, every: c.billingMilestoneCount, sizes: c.billingSizes }, names: (c.invoiceNames ?? null) as Record<string, string> | null, projects: c.projects },
    new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" }),
  );
  const folder = await exportFolder(project.client.name, project.name || project.type, { type, others, year, batch, preview });
  // what a file is saved as there ("Reel 6 - Libido.mp4", lib/driveNames),
  // past the names already in it; a kind we don't name keeps its own
  const files = folder.id ? (await children(folder.id)).filter((f) => !f.folder) : [];
  const nameFor = (file: Pick<FrameioFile, "name" | "width" | "height">) =>
    deliveryFileName(
      { type, title: task.title, originalTitle: task.originalTitle, client: project.client.name, project: project.name || project.type, fileName: file.name, vertical: isVertical(file) },
      files.map((f) => f.name),
    ) ?? file.name;
  // the same file (its size agrees to the byte) when it's already there
  // under this piece's own name: trying again after one of several copies
  // failed never makes a second. Another piece's file is never taken for it
  // (Abhishek, 8 Dec 2026: Reel 3's Frame.io link held Reel 4's video, and
  // Reel 3 was quietly given Reel 4's file); the prompt says so instead.
  const base = (name: string) => name.replace(/(\s+v\d+)?\.[A-Za-z0-9]{2,5}$/, "").toLowerCase();
  const sameSize = (file: FrameioFile) => (file.size ? files.filter((f) => f.size === file.size) : []);
  const already = (file: FrameioFile) => sameSize(file).find((f) => base(f.name) === base(nameFor(file)));
  const elsewhere = (file: FrameioFile) => (already(file) ? undefined : sameSize(file)[0]);
  return { ...folder, nameFor, already, elsewhere };
}

// Copies it, and hands back the Drive link so the delivery can carry it.
// sent: how far it is, bytes of all, as it goes (the copy's own route,
// api/drive-copy, streams it to the page); stop: cancelled there.
export async function copyFrameioFileToDrive(
  ref: FileRef,
  fileId: string,
  sent?: (bytes: number, of: number) => void,
  stop?: AbortSignal
): Promise<{ url?: string; path?: string; folder?: string; error?: string }> {
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };
  if (actor.role === "employee") return { error: "Only the core team can deliver a file." };

  const task = await workOf(ref);
  if (!task?.frameioLink) return { error: "This task has no Frame.io link." };

  try {
    const shareId = await shareIdFrom(task.frameioLink);
    if (!shareId) return { error: "That Frame.io link doesn't lead to a share." };
    // re-listed rather than trusting what the prompt was showing: these
    // download addresses are signed and short-lived
    const file = (await shareFiles(shareId, { otherFormat: /trailer/i.test(task.type ?? "") })).find((f) => f.id === fileId);
    if (!file) return { error: "That file is no longer in the share." };
    if (!file.downloadUrl || !file.ready) return { error: "Frame.io hasn't finished processing that file yet." };

    const folder = await deliveryFolder(task, false);
    const there = folder.already(file);
    // folder: the one it went in, the delivery's link when several go (FrameioCopy)
    if (there) return { url: `https://drive.google.com/file/d/${there.id}/view`, path: `${folder.path} / ${there.name}`, folder: folder.id };
    const name = folder.nameFor(file);
    const size = file.size ?? 0;
    const uploaded = await uploadFromUrl(file.downloadUrl, { name, type: file.mediaType ?? "video/mp4", size }, folder.id, typeof sent === "function" ? (bytes) => sent(bytes, size) : undefined, stop instanceof AbortSignal ? stop : undefined);
    return { url: uploaded.url, path: `${folder.path} / ${name}`, folder: folder.id };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't copy that file." };
  }
}

// A finished file added by hand on a project's file (dropped, pasted or
// chosen): where the browser sends it, straight to Drive, into the folder and
// under the name a copy from Frame.io gets. width and height: a video's, so
// a vertical one is named as one.
export async function startFileUpload(
  ref: FileRef,
  file: { name: string; type: string; size: number; width?: number; height?: number }
): Promise<{ url?: string; folder?: string; error?: string }> {
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };
  if (actor.role === "employee") return { error: "Only the core team can deliver a file." };
  if (!file.name || !(file.size > 0)) return { error: "That file is empty." };

  try {
    const work = await workOf(ref);
    if (!work) return { error: "That file no longer exists." };
    const folder = await deliveryFolder(work, false);
    const name = folder.nameFor({ name: file.name, width: file.width ?? null, height: file.height ?? null });
    const h = await headers();
    // the folder too: several files are delivered as it (uploads.ts)
    return { url: await resumableUploadUrl({ name, type: file.type, size: file.size }, folder.id, h.get("origin") ?? `https://${h.get("host")}`), folder: folder.id };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Google Drive couldn't take the file." };
  }
}

// Approving a project's file from its row (Abhishek, 1 Dec 2026): delivered
// with the link given, or the one its task already has. The task that fills
// it is delivered with it, under the Board's own rules (a first review is
// graded); one already delivered without its link, or a file with no task,
// just takes the link.
export async function approveFile(fileId: string, { driveLink = "", grade }: { driveLink?: string; grade?: string } = {}): Promise<TaskFormState> {
  const actor = await sessionActor();
  if (!actor) return { error: "Your session has ended. Please sign in again." };
  if (actor.role === "employee") return { error: "Only the core team can deliver a file." };

  const file = await prisma.projectAsset.findUnique({
    where: { id: fileId },
    select: { name: true, link: true, deliveredAt: true, projectId: true, task: { select: { id: true, status: true, workflow: true, driveLink: true, frameioLink: true } } },
  });
  if (!file) return { error: "That file no longer exists." };
  if (file.deliveredAt) return { error: "This file has already been delivered." };
  let link: string | null;
  try {
    // given here, else the Drive link already on it (put in for the client to look at), else its task's
    link = requireLinkOrNull(driveLink, "Final link") ?? (finalLink(file.link) ? file.link : taskFinalLink(file.task));
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That link isn't valid." };
  }
  if (!link) return { error: "Add the file, or its final or Drive link." };
  if (!finalLink(link)) return { error: "That's a Frame.io review link. Add the final or Drive link." };

  const { task } = file;
  const final = link;
  const res = await withUndo(
    [{ table: "ProjectAsset", id: fileId }, ...(task ? [{ kind: "task" as const, id: task.id }] : [])],
    async (): Promise<TaskFormState> => {
      if (task && task.status !== "delivered_and_uploaded") {
        const moved = await changeStatus(task.id, "delivered_and_uploaded", { driveLink: final, grade });
        if (moved.error) return moved;
      } else if (task) {
        await prisma.task.update({ where: { id: task.id }, data: { driveLink: final } });
      }
      // whatever kind of work its task is: delivering only fills production's (lib/deliverableLink)
      await prisma.projectAsset.update({ where: { id: fileId }, data: { link: final, deliveredAt: new Date() } });
      return { success: true };
    },
    { label: `Approved "${file.name}"` },
  );
  // a file put in Drive by hand, named as the app names its copies; a task
  // moved to Delivered just now had that done on the way (lib/deliverableLink)
  if (res.success && (!task || task.status === "delivered_and_uploaded")) {
    const work = await workOf({ file: fileId });
    if (work?.type && !isFix(work.originalTitle ?? work.title)) {
      await nameDelivered(final, { type: work.type, title: work.title, originalTitle: work.originalTitle, client: work.project.client.name, project: work.project.name || work.project.type }).catch((err) => console.error("approve: file not renamed", err));
    }
  }
  if (res.success) {
    revalidatePath("/board");
    revalidatePath("/clients/[slug]", "page");
    revalidatePath(`/projects/${file.projectId}`);
  }
  return res;
}

// Answering an overdue notice for a frozen task (lib/taskTrack overdueToAnswer):
// a new completion date, today or later, and the reason, on a task that's
// the person's own. The move is kept like any other, and the task's overdue
// notices count as read.
// An overdue task someone may answer for: theirs; a Lead's, for their
// departments' frozen work; or a Level 1 looking as them. The record says who set it.
async function overdueTask(kind: "task" | "work", id: string) {
  const [me, lookingAs] = await Promise.all([getRealViewer(), getSessionUserId()]);
  if (!me) return { error: "Your session has ended. Please sign in again." } as const;
  const select = { dueDate: true, strikes: true, assignedToId: true, createdById: true, sortOrder: true } as const;
  const row = kind === "task" ? await prisma.task.findUnique({ where: { id }, select }) : await prisma.workTask.findUnique({ where: { id }, select });
  const owner = row?.assignedToId ?? row?.createdById;
  if (!row || !owner || (owner !== me.id && !(isFounder(me) && lookingAs === owner) && !(await frozenFor(me, id)))) return { error: "That task isn't yours to move." } as const;
  return { me, row, owner };
}

// Any day, with a reason (Abhishek, 5 Nov 2026): an earlier day becomes its
// due date as it is, counted late for that date only once (overdueFor), and
// the task is open again (lib/taskTrack overdueToAnswer)
// kept as the person's step to undo (lib/undo)
export async function answerOverdue(kind: "task" | "work", id: string, day: string, reason: string) {
  return withUndo([{ kind, id }], () => answerOverdueNow(kind, id, day, reason));
}

async function answerOverdueNow(kind: "task" | "work", id: string, day: string, reason: string): Promise<{ error?: string }> {
  const why = reason.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "Pick a day." };
  if (!why) return { error: "Add a short reason." };
  const found = await overdueTask(kind, id);
  if ("error" in found) return { error: found.error };
  const { me, row, owner } = found;
  const due = new Date(day);
  const data = { dueDate: due, ...(day < dayOf(new Date()) && { overdueFor: due }) };
  if (kind === "task") await prisma.task.update({ where: { id }, data });
  else await prisma.workTask.update({ where: { id }, data });
  await Promise.all([
    recordDateChange({ kind, id }, row.dueDate, due, why, me.id, row.strikes),
    prisma.notice.updateMany({ where: { forId: owner, kind: "overdue", readAt: null, ...(kind === "task" ? { taskId: id } : { workTaskId: id }) }, data: { readAt: new Date() } }),
  ]);
  revalidatePath("/", "layout");
  return {};
}

// Answering it for work that was in fact finished, only not ticked off then
// (Abhishek, 23 Oct 2026): done, on the day picked (any day up to today),
// with why it wasn't ticked. History, its delivered day and its deadline
// read that day as when it was finished.
// kept as the person's step to undo (lib/undo)
export async function finishOverdue(kind: "task" | "work", id: string, day: string, reason: string) {
  return withUndo([{ kind, id }], () => finishOverdueNow(kind, id, day, reason));
}

async function finishOverdueNow(kind: "task" | "work", id: string, day: string, reason: string): Promise<{ error?: string }> {
  const why = reason.trim();
  const today = dayOf(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today) return { error: "Pick the day it was finished: today or earlier." };
  if (!why) return { error: "Add a short reason." };
  const found = await overdueTask(kind, id);
  if ("error" in found) return { error: found.error };
  const { me, row, owner } = found;
  // that evening, or now if it's today
  const at = day === today ? new Date() : new Date(`${day}T18:00:00+05:30`);
  const started = new Date();
  if (kind === "work") {
    const res = await moveWorkTask(id, "done", row.sortOrder);
    if (res.error) return { error: res.error };
    await prisma.workTask.update({ where: { id }, data: { completedAt: at } });
  } else {
    // done as a tick is (no Drive link asked of your own task)
    const res = await changeStatus(id, "delivered_and_uploaded", {}, true);
    if (res.error) return { error: res.error };
    await countTickAt(id, started, at);
  }
  await Promise.all([
    // the due date kept (from and to the same): its record reads as ticked off late, not moved
    recordDateChange({ kind, id }, row.dueDate, row.dueDate, why, me.id, row.strikes),
    prisma.notice.updateMany({ where: { forId: owner, kind: "overdue", readAt: null, ...(kind === "task" ? { taskId: id } : { workTaskId: id }) }, data: { readAt: new Date() } }),
  ]);
  revalidatePath("/", "layout");
  return {};
}
