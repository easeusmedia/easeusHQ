import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { after } from "next/server";
import { fillLeadPictures } from "@/lib/leadChannel";
import { syncSalesInboxIfDue } from "@/lib/mailSync";
import { getViewer } from "@/lib/viewer";
import { prisma } from "@/lib/prisma";
import { addsPages, addsStages, buildsDepartment, DEPT, editsTemplates, isFounder, leadWhere } from "@/lib/scope";
import { visibleDepartments } from "../../departments";
import { DepartmentHead } from "../../DepartmentHead";
import { boardsOf, childCards, loadBoard, loadSheet, marketCards, movedOn, moveTargets, ownedBy, ownerOf, ownersOf, peopleOf, resolvePath, sheetCounts, templatesOf, type Owner } from "../../space/data";
import { LeadsView } from "../../space/LeadsView";
import { OwnerGrid } from "../../space/OwnerGrid";
import { NewPortal, SpaceGrid, SpaceTitle } from "../../space/SpaceGrid";
import { PortalView } from "../../space/PortalView";

export const dynamic = "force-dynamic";
// the server actions on the page too: importing leads waits on Claude (ImportLeads)
export const maxDuration = 60;

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// A department's section (its portals, as cards) or portal (its boards, one
// open at a time: ?board=<slug>, else the first; a lead opens on ?lead=<id>).
// Only for the people in the department (Level 1: every one). In Sales each
// person's leads are their own: Level 1 opens one person's markets
// (…/outreach/<person>/podcast) and everyone else has theirs (…/outreach/podcast).
export default async function SpacePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; path: string[] }>;
  searchParams: Promise<{ board?: string | string[]; lead?: string | string[] }>;
}) {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  const [{ slug, path }, query] = await Promise.all([params, searchParams]);
  const team = (await visibleDepartments(viewer)).find((d) => d.slug === slug);
  if (!team) notFound();
  // Sales' boards count opens and replies from the sales inbox: read it
  // again after this page has gone (at most every 10 minutes)
  if (slug === "sales") after(() => syncSalesInboxIfDue());
  const keep = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  const withQuery = (href: string) => `${href}${keep.size ? `?${keep}` : ""}`;
  // Sales, as Level 1: one person's outreach at a time. Their step comes
  // after the section's (…/outreach/<person>, …/outreach/<person>/podcast)
  const founder = slug === DEPT.sales && isFounder(viewer);
  let nodes = await resolvePath(team.id, path);
  let owner: Owner | null = null;
  const owners = slug === DEPT.sales && (founder || !nodes) ? await ownersOf(team.id) : [];
  if (!nodes && path.length > 1) {
    const them = owners.find((o) => o.slug === path[1]);
    const rest = them ? await resolvePath(team.id, [path[0], ...path.slice(2)]) : null;
    if (them && rest?.[0].kind === "section") {
      // anyone else has only their own, without that step
      if (!founder) redirect(withQuery(`/org/${slug}/${[path[0], ...path.slice(2)].join("/")}`));
      nodes = rest;
      owner = them;
    }
  }
  if (!nodes) {
    // an old link through a section that's gone: the portal moved up; an
    // old link to a portal since put in a section (Sales > Podcast, now in
    // Outreach: 3 Nov 2026): the portal moved down
    const up = path.length === 2 && (await resolvePath(team.id, path.slice(1)));
    const down = path.length === 1 && (await prisma.space.findFirst({ where: { teamId: team.id, slug: path[0], kind: "portal", parent: { kind: "section", parentId: null } }, select: { parent: { select: { slug: true } } } }));
    if (!up && !down) {
      // someone no longer in Sales, or the last of what was to assign: their section
      const section = slug === DEPT.sales && path.length > 1 ? await resolvePath(team.id, [path[0]]) : null;
      if (section?.[0].kind === "section") redirect(`/org/${slug}/${path[0]}`);
      notFound();
    }
    redirect(withQuery(`/org/${slug}/${down ? `${down.parent!.slug}/${path[0]}` : path[1]}`));
  }

  const node = nodes[nodes.length - 1];
  const home = `/org/${slug}`;
  const href = (i: number) => [home, ...nodes.slice(0, i + 1).map((n) => n.slug)].join("/");
  // the steps above this page: the department, then any section it's in
  const parents = [{ name: team.name, href: home }, ...nodes.slice(0, -1).map((n, i) => ({ name: n.name, href: href(i) }))];
  const canBuild = buildsDepartment(viewer, team.id);
  // a new portal, board or Leads tab: Sales' Level 2 too
  const canAdd = addsPages(viewer, team.id);
  const here = href(nodes.length - 1);

  // Sales' Outreach: each market with its boards. Level 1 has them under
  // each person, or only the one whose page this is; anyone else, their own.
  if (node.kind === "section" && slug === DEPT.sales) {
    const shown = owner ? [owner] : owners;
    const [groups, templates] = await Promise.all([marketCards(team.id, node.id, here, leadWhere(viewer), founder && shown.length ? { owners: shown, all: owners } : undefined), templatesOf(team.id, "portal")]);
    const people = groups.flatMap((g) => (g.owner ? [{ owner: g.owner, cards: g.cards }] : []));
    const split = founder && people.some((g) => g.cards.length > 0);
    return (
      <>
        <DepartmentHead parents={owner ? [...parents, { name: node.name, href: here }] : parents} aside={split && canAdd && <NewPortal teamId={team.id} parentId={node.id} base={here} templates={templates} />}>
          {owner ? <h1 className="min-w-0 text-2xl font-semibold tracking-tight">{owner.name}</h1> : <SpaceTitle id={node.id} name={node.name} canRename={canBuild} />}
        </DepartmentHead>
        {split ? (
          <OwnerGrid groups={people} named={!owner} teamId={team.id} parentId={node.id} base={here} canBuild={canBuild} />
        ) : (
          <SpaceGrid teamId={team.id} parentId={node.id} kind="portal" base={here} cards={groups[0]?.cards ?? []} canBuild={canBuild} canAdd={canAdd} templates={templates} />
        )}
      </>
    );
  }
  if (node.kind === "section") {
    const [cards, templates] = await Promise.all([childCards(team.id, node.id, here, leadWhere(viewer)), templatesOf(team.id, "portal")]);
    const leads = cards.reduce((n, c) => n + c.leads, 0);
    return (
      <>
        <DepartmentHead parents={parents} aside={cards.length > 0 && `${plural(cards.length, "portal")} holding ${plural(leads, "lead")}`}>
          <SpaceTitle id={node.id} name={node.name} canRename={canBuild} />
        </DepartmentHead>
        <SpaceGrid teamId={team.id} parentId={node.id} kind="portal" base={here} cards={cards} canBuild={canBuild} canAdd={canAdd} templates={templates} />
      </>
    );
  }

  // a portal in it, as Level 1, without whose (a link from a notice, Claude's
  // or a new portal's): the one who has the lead asked for, else the first
  if (founder && !node.leadBank && !owner && nodes.length > 1 && owners.length) {
    const asked = typeof query.lead === "string" ? await prisma.lead.findUnique({ where: { id: query.lead }, select: { assignedToId: true } }) : null;
    redirect(withQuery(`${home}/${nodes[0].slug}/${((asked && ownerOf(owners, asked.assignedToId)) ?? owners[0]).slug}/${node.slug}`));
  }
  const whose = owner ? ownedBy(owner, owners) : leadWhere(viewer);

  // a portal: its boards as tabs, the open one in full
  const boards = await boardsOf(node.id);
  const pick = typeof query.board === "string" ? query.board : undefined;
  const active = boards.find((b) => b.slug === pick) ?? boards[0];

  // Sales > Leads: each tab a spreadsheet of the leads found
  if (node.leadBank) {
    const [sheet, targets, counts, moved] = await Promise.all([active ? loadSheet(active.id, whose) : null, moveTargets(team.id), sheetCounts(boards.map((b) => b.id), whose), founder && active ? movedOn(team.id, active.slug) : []]);
    // the pictures still missing, a few more each time the tab is opened (lib/leadChannel)
    if (active && sheet?.leads.some((l) => !l.picture)) {
      const h = await headers();
      const host = h.get("x-forwarded-host") ?? h.get("host");
      const origin = host ? `${h.get("x-forwarded-proto") ?? "https"}://${host}` : undefined;
      after(() => fillLeadPictures(active.id, origin).catch(() => 0));
    }
    return (
      <>
        <DepartmentHead parents={parents}>
          <SpaceTitle id={node.id} name={node.name} canRename={canBuild} />
        </DepartmentHead>
        <LeadsView teamId={team.id} portal={{ id: node.id, name: node.name }} boards={boards} counts={counts} sheet={sheet} targets={targets} canBuild={canBuild} canAdd={canAdd} founder={founder} moved={moved} viewerId={viewer.id} initialLeadId={typeof query.lead === "string" ? query.lead : null} />
      </>
    );
  }
  const [board, people, boardTemplates, targets] = await Promise.all([active ? loadBoard(active.id, whose) : null, peopleOf(team.id), templatesOf(team.id, "board"), moveTargets(team.id)]);
  return (
    <>
      <DepartmentHead parents={owner ? [...parents, { name: owner.name, href: `${home}/${nodes[0].slug}/${owner.slug}` }] : parents}>
        <SpaceTitle id={node.id} name={node.name} canRename={canBuild} />
      </DepartmentHead>
      <PortalView
        // another person's, or another market, starts afresh
        key={`${owner?.slug ?? ""}/${node.id}`}
        teamId={team.id}
        portal={{ id: node.id, name: node.name }}
        boards={boards}
        board={board}
        people={people}
        // in Sales only Level 1 gives a lead to someone else
        canAssign={founder || slug !== DEPT.sales}
        ownerId={owner?.id ?? null}
        canBuild={canBuild}
        canAdd={canAdd}
        canAddStage={addsStages(viewer, team.id)}
        canEditTemplates={editsTemplates(viewer, team.id)}
        boardTemplates={boardTemplates}
        targets={targets}
        initialLeadId={typeof query.lead === "string" ? query.lead : null}
      />
    </>
  );
}
