import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getAllUsers, assignOptionsFor } from "@/lib/users";
import { getViewer } from "@/lib/viewer";
import { effectiveRole, worksTheBoard } from "@/lib/scope";
import { IN_PROGRESS, OWN_DONE } from "@/lib/workflow";
import { finishedAt } from "@/lib/delivered";
import { dayOf } from "@/lib/editorKpi";
import { PUBLIC_CLIENT_SELECT, PUBLIC_USER_SELECT } from "@/lib/publicUser";
import { loadWork, ROLE_KINDS_SELECT, roleKinds } from "../workData";
import { TodoList } from "./TodoList";
import { WorkNotionSyncButton } from "./WorkNotionSyncButton";

export const dynamic = "force-dynamic";

// Your own work, as a to-do list: your to-dos and your client work
// together, by the day each is due. A Member in Production works from the
// Board instead, where their stages are.
export default async function MyTasksPage() {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (worksTheBoard(viewer)) redirect("/board");

  const [work, users, tasks, done, doneTasks, kinds, me] = await Promise.all([
    loadWork(viewer, "mine", { withQueue: false }),
    getAllUsers(),
    // your client work, and what you've been brought onto: anything still
    // open. Final export ready is your part done: it stays on the board's
    // queue for the upload (Abhishek, 23 Oct 2026); with the client for
    // approval, done too until their changes bring it back (lib/workflow OWN_DONE)
    prisma.task.findMany({
      where: { OR: [{ assignedToId: viewer.id }, { shares: { some: { userId: viewer.id } } }], status: { in: IN_PROGRESS.filter((s) => !OWN_DONE.includes(s)) }, project: { client: { status: "current" } } },
      include: { assignedTo: { select: PUBLIC_USER_SELECT }, tags: true, project: { include: { client: { select: PUBLIC_CLIENT_SELECT } } } },
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
    }),
    // and everything they've ever finished, to look back over (and tick back if it was a slip)
    prisma.workTask.findMany({ where: { assignedToId: viewer.id, status: "done" }, select: { id: true, title: true, completedAt: true, updatedAt: true }, orderBy: { completedAt: "desc" } }),
    prisma.task.findMany({
      where: { assignedToId: viewer.id, status: { in: OWN_DONE } },
      select: { id: true, title: true, updatedAt: true, workflow: true, status: true, project: { select: { client: { select: { name: true } } } } },
      orderBy: { updatedAt: "desc" },
    }),
    // your Production roles and their kinds of work: what "Add task" offers
    // (everyone else's work is a plain to-do)
    prisma.jobTitle.findMany({
      where: { holders: { some: { id: viewer.id } }, team: { slug: "production" } },
      select: ROLE_KINDS_SELECT,
      orderBy: { sortOrder: "asc" },
    }),
    prisma.user.findUnique({ where: { id: viewer.id }, select: { notionWorkbookDbId: true, team: { select: { slug: true } } } }),
  ]);
  // finished when their part was done (lib/workflow OWN_DONE), not at the task's last edit
  const toClient = doneTasks.filter((t) => t.status === "sent_for_client_approval").map((t) => t.id);
  const [finished, sent] = await Promise.all([finishedAt(doneTasks.filter((t) => t.status !== "sent_for_client_approval").map((t) => t.id)), finishedAt(toClient, true)]);

  return (
    // TodoList sets its own width: narrow (compact) or across the page (full)
    <div className="w-full">
      <TodoList
        today={dayOf(new Date())}
        todos={work.tasks}
        tasks={tasks}
        done={[
          ...done.map((t) => ({ id: t.id, title: t.title, kind: "todo" as const, at: (t.completedAt ?? t.updatedAt).toISOString(), changed: t.updatedAt.toISOString(), client: null })),
          ...doneTasks.map((t) => ({ id: t.id, title: t.title, kind: "task" as const, workflow: t.workflow, at: (finished.get(t.id) ?? sent.get(t.id) ?? t.updatedAt).toISOString(), client: t.project.client.name })),
        ].sort((a, b) => b.at.localeCompare(a.at))}
        // each role's kinds of work (workData.ts roleKinds)
        kinds={roleKinds(kinds)}
        projects={work.projects}
        assignees={work.assignable}
        editors={assignOptionsFor(viewer, users).map((u) => ({ id: u.id, name: u.name }))}
        taskTags={work.taskTags}
        actingUserId={viewer.id}
        actingRole={effectiveRole(viewer)}
      />
      {(!!me?.notionWorkbookDbId || me?.team?.slug === "production" || me?.team?.slug === "client-services") && (
        <div className="mt-8 flex justify-center">
          <WorkNotionSyncButton />
        </div>
      )}
    </div>
  );
}
