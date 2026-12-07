import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getRealUserId, getRealViewer, getSessionUserId } from "@/lib/auth";
import { getAllUsers, onStaff } from "@/lib/users";
import { logout } from "./actions";
import { Sidebar } from "./Sidebar";
import { allDepartments } from "./org/departments";
import { ownersOf, spaceTree } from "./org/space/data";
import { Pulse } from "./Pulse";
import { Spotlight } from "./Spotlight";
import { ApprovalWatcher } from "./ApprovalWatcher";
import { FeedbackWatcher } from "./FeedbackWatcher";
import { canEditPeople, DEPT, isFounder, isMember, LEVEL_LABEL, runsClients, worksTheBoard, seesClient, seesClients, connectsClaude, sidesOf, seesTeamWork } from "@/lib/scope";
import { ViewAsBanner } from "./ViewAsBanner";
import { getViewer } from "@/lib/viewer";
import { isAbhishekOrAdmin } from "@/lib/actingUser";
import { Assistant } from "./assistant/Assistant";
import { MainScroll } from "./MainScroll";
import { ClientDock } from "./clients/ClientDock";
import { PeopleProvider } from "./photos";
import { ACTIVE_WINDOW_MS } from "./presence/constants";
import { logoSrcAt } from "@/lib/photos";
import { logoVersions } from "@/lib/pictureVersions";
import { liveLine } from "@/lib/live";
import { overdueToAnswer } from "@/lib/taskTrack";
import { FrozenTasks } from "./FrozenTasks";
import { UndoRedo } from "./UndoRedo";
import { undoStepFor } from "@/lib/undo";
import { UploadsPanel } from "./UploadsPanel";

export default async function TasksLayout({ children }: { children: React.ReactNode }) {
  // read server-side so the very first paint already matches the user's
  // saved preference — a client-only localStorage read meant every reload
  // rendered open by default, then snapped collapsed a moment later once
  // the effect ran, which is the "flickers open then collapses" bug
  const jar = await cookies();
  const sidebarOpen = jar.get("tasks-sidebar-open")?.value !== "0";

  // Everything the frame needs, asked for at once: this renders on every
  // page and every live refresh, so its queries running one after another
  // was a fixed cost on every click. Two rounds to the database now: who's
  // signed in, then all of the rest side by side.
  const [realUserId, sessionUserId, viewer, users, clientRows, draftContracts, teams, spaces, noticesWaiting, toAnswer, logos, undoStep] = await Promise.all([
    getRealUserId(),
    getSessionUserId(),
    getViewer(),
    getAllUsers().catch(() => []),
    // the current clients: the sidebar's tree and the client bar — everyone sees them
    prisma.client.findMany({
      where: { status: "current" },
      select: { id: true, slug: true, name: true, editors: { select: { id: true } }, hiddenFrom: { select: { id: true } } },
      // the same order as the Clients dashboard
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    // clients who've sent their contract form, waiting on us for the terms
    prisma.contract.count({ where: { status: "draft" } }).catch(() => 0),
    allDepartments(),
    // every department's portals (and any older sections with theirs); the
    // ones this person may open are nested under them in the sidebar
    allDepartments()
      .then((all) => spaceTree(all.map((d) => d.id)))
      .catch(() => []),
    // their notices: a number on Home until each is cleared, the same ones
    // Home lists (16 Oct 2026: it used to clear once Home was opened)
    getViewer()
      .then((v) => (v ? prisma.notice.count({ where: { OR: [{ forId: v.id }, ...(isFounder(v) ? [{ forId: null }] : [])] } }) : 0))
      .catch(() => 0),
    // everyone's overdue work is frozen until it has a new date and a
    // reason (a Level 1 looking as someone sees theirs, below)
    Promise.all([getRealViewer(), getSessionUserId()])
      .then(([me, as]) => (me && me.id === as ? overdueToAnswer(me) : []))
      .catch(() => []),
    // each logo's version, for its address: not the logos themselves
    logoVersions().catch(() => new Map<string, string>()),
    // their last change to a task, to undo or redo (lib/taskUndo)
    getRealUserId()
      .then((id) => (id ? undoStepFor(id) : null))
      .catch(() => null),
  ]);
  if (!sessionUserId) redirect("/login");
  const sessionUser = users.find((u) => u.id === sessionUserId);
  if (!sessionUser || !viewer) redirect("/login"); // stale/deleted-user cookie
  // a Level 1 looking as someone else (lib/auth): who they really are, and
  // everyone they could look as
  const realUser = users.find((u) => u.id === realUserId);
  const viewingAs = realUserId !== sessionUserId;
  const viewAsPeople =
    realUser && isFounder(realUser) ? users.filter((u) => onStaff(u) && u.id !== realUser.id).map((u) => ({ id: u.id, name: u.name, level: LEVEL_LABEL[u.role] })) : null;

  // looking as someone: their frozen work, as they'd see it (a Level 1 can set the dates for them)
  const frozen = viewingAs ? await overdueToAnswer(viewer).catch(() => []) : toAnswer;

  // Founders and Leads run things; Members do their own work
  const isOps = !isMember(viewer);
  const contractsWaiting = isOps ? draftContracts : 0;
  const hearsFromClients = runsClients(viewer);
  // an editor has only the clients given to them (lib/scope)
  const editor = worksTheBoard(viewer);
  // none at all for Sales alone: they don't work on clients
  const currentClients = clientRows
    .filter((c) => seesClients(viewer) && seesClient(viewer, c))
    .map((c) => ({ id: c.id, slug: c.slug, name: c.name, logo: logoSrcAt(c.slug, logos.get(c.id)) }));

  // the departments they may open under Organization: Level 1 all, others their own
  const departments = isFounder(viewer) ? teams : teams.filter((t) => viewer.departments.some((d) => d.id === t.id));
  const sales = departments.find((d) => d.slug === DEPT.sales);
  const owners = isFounder(viewer) && sales ? await ownersOf(sales.id).catch(() => []) : [];
  const departmentTree = departments.map((d) => ({
    ...d,
    children: spaces
      .filter((s) => s.teamId === d.id && s.parentId === null)
      .map((s) => {
        const href = `/org/${d.slug}/${s.slug}`;
        const portals = spaces.filter((p) => p.parentId === s.id && p.kind === "portal").map((p) => ({ id: p.id, slug: p.slug, name: p.name }));
        const under = (at: string, key = "") => portals.map((p) => ({ ...p, id: `${key}${p.id}`, href: `${at}/${p.slug}` }));
        // Sales, for Level 1: each person, with every market under them
        // (what's to assign only links to its page)
        const people = d.slug === DEPT.sales && portals.length ? owners : [];
        return {
          id: s.id,
          slug: s.slug,
          name: s.name,
          href,
          children: people.length
            ? people.map((o) => ({ id: o.slug, slug: o.slug, name: o.name, href: `${href}/${o.slug}`, person: !!o.id, ...(o.id && { children: under(`${href}/${o.slug}`, `${o.slug}:`) }) }))
            : under(href),
        };
      }),
  }));

  const photos = Object.fromEntries(users.flatMap((u) => (u.avatarUrl ? [[u.name, u.avatarUrl]] : [])));
  // eslint-disable-next-line react-hooks/purity -- a server render: "now" is the moment of this request
  const now = Date.now();
  const online = users
    .filter((u) => onStaff(u) && u.lastSeenAt && now - u.lastSeenAt.getTime() < ACTIVE_WINDOW_MS)
    .map((u) => u.name);

  return (
    <PeopleProvider
      photos={photos}
      online={online}
      self={sessionUser.name}
      names={Object.fromEntries(users.map((u) => [u.id, u.name]))}
      departments={Object.fromEntries(teams.map((t) => [t.id, t.name]))}
    >
    <FrozenTasks items={frozen}>
    {/* their own look (the profile menu's Theme): dark, or mist (globals.css) */}
    <div className="app-root flex h-screen bg-background text-foreground max-lg:h-dvh" data-theme={realUser?.theme === "mist" ? "mist" : "dark"}>
      <Pulse live={liveLine()} />
      <UploadsPanel />
      {viewingAs && <ViewAsBanner name={sessionUser.name} level={LEVEL_LABEL[sessionUser.role]} />}
      <Spotlight />
      <Sidebar
        isOps={isOps}
        isFounder={isFounder(viewer)}
        seesTeamWork={seesTeamWork(viewer)}
        // the departments they may open under Organization: Level 1 all, others their own
        departments={departmentTree}
        viewAsPeople={viewAsPeople}
        canSeeFinance={canEditPeople(sessionUser)}
        name={sessionUser.name}
        // their own account to change: not while looking as someone else
        account={viewingAs ? null : { id: sessionUser.id, name: sessionUser.name, email: sessionUser.email, claude: connectsClaude(viewer) }}
        fullAccess={isAbhishekOrAdmin(sessionUser)}
        isEditor={editor}
        contractsWaiting={contractsWaiting}
        noticesWaiting={noticesWaiting}
        theme={realUser?.theme === "mist" ? "mist" : "dark"}
        clients={currentClients}
        showClients={seesClients(viewer)}
        logout={logout}
        initialOpen={sidebarOpen}
        sides={sidesOf(viewer)}
      />
      {/* the page scrolls; the client bar floats over its foot, and the page
          makes room for it whenever it's there (and, on a phone or tablet,
          for the menu and Nyra's buttons) */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <MainScroll className="min-h-0 flex-1 overflow-y-auto p-(--page-pad) [--page-pad:--spacing(4)] sm:[--page-pad:--spacing(5)] xl:[--page-pad:--spacing(6)] [&:has(+[data-dock])]:pb-24 max-lg:pb-20">{children}</MainScroll>
        <ClientDock clients={currentClients} />
      </div>
      {sessionUser.role === "employee" && <ApprovalWatcher userId={sessionUser.id} />}
      {hearsFromClients && <FeedbackWatcher />}
      <UndoRedo step={undoStep} />
      {/* the admin's assistant, over whatever page is open */}
      {canEditPeople(sessionUser) && <Assistant name={sessionUser.name.split(" ")[0]} />}
    </div>
    </FrozenTasks>
    </PeopleProvider>
  );
}
