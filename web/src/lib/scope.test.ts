import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assigneeWhere,
  canAssign,
  canEditPeople,
  canEditTag,
  canSeeMember,
  canSetAccess,
  peopleWhere,
  runsClients,
  runsProduction,
  seesClients,
  sidesOf,
  addsPages,
  addsStages,
  editsTemplates,
  leadWhere,
  seesLead,
  seesEveryTeam,
  seesTeamWork,
  visibleClientWhere,
  visibleTagWhere,
  worksTheBoard,
  type Viewer,
} from "./scope.ts";

const PROD = { id: "t-prod", slug: "production" };
const CS = { id: "t-cs", slug: "client-services" };
const SALES = { id: "t-sales", slug: "sales" };

const ashmit: Viewer = { id: "u-ashmit", role: "admin", email: "ashmit@easeus.media", teamId: null, departments: [] };
const abhishek: Viewer = { id: "u-abhishek", role: "admin", email: "abhishek@easeus.media", teamId: PROD.id, departments: [PROD] };
const jyotsna: Viewer = { id: "u-jyotsna", role: "core", email: "j@easeus.media", teamId: CS.id, departments: [CS, PROD] };
const pankaj: Viewer = { id: "u-pankaj", role: "core", email: "p@easeus.media", teamId: SALES.id, departments: [SALES] };
const sparsh: Viewer = { id: "u-sparsh", role: "employee", email: "s@easeus.media", teamId: PROD.id, departments: [PROD] };
const unplaced: Viewer = { id: "u-new", role: "core", email: "n@easeus.media", teamId: null, departments: [] };

const person = (v: Viewer) => ({ id: v.id, role: v.role, teamId: v.teamId, departmentIds: v.departments.map((d) => d.id) });

test("Founders see everything; a Member only their own work", () => {
  assert.deepEqual(assigneeWhere(ashmit), {});
  assert.deepEqual(assigneeWhere(abhishek), {});
  assert.deepEqual(assigneeWhere(sparsh), { OR: [{ assignedToId: sparsh.id }, { shares: { some: { userId: sparsh.id } } }] });
  assert.equal(seesEveryTeam(abhishek), true);
  assert.equal(seesEveryTeam(jyotsna), false);
});

test("a Lead sees their departments' work and their own, never a Founder's", () => {
  assert.deepEqual(assigneeWhere(jyotsna), {
    OR: [{ assignedToId: jyotsna.id }, { shares: { some: { userId: jyotsna.id } } }, { teamId: { in: [CS.id, PROD.id] }, NOT: { assignedTo: { role: "admin" } } }],
  });
  // a Lead with no department sees only themselves
  assert.deepEqual(assigneeWhere(unplaced), {
    OR: [{ assignedToId: unplaced.id }, { shares: { some: { userId: unplaced.id } } }, { teamId: { in: [] }, NOT: { assignedTo: { role: "admin" } } }],
  });
});

test("the directory: a Lead sees the non-Founders in their departments", () => {
  assert.deepEqual(peopleWhere(ashmit), {});
  assert.deepEqual(peopleWhere(sparsh), { id: sparsh.id });
  assert.deepEqual(peopleWhere(pankaj), {
    OR: [{ id: pankaj.id }, { role: { not: "admin" }, OR: [{ teamId: { in: [SALES.id] } }, { departments: { some: { id: { in: [SALES.id] } } } }] }],
  });
  assert.equal(canSeeMember(jyotsna, person(sparsh)), true);
  assert.equal(canSeeMember(jyotsna, person(abhishek)), false); // never upward
  assert.equal(canSeeMember(pankaj, person(sparsh)), false); // another department
  assert.equal(canSeeMember(sparsh, person(jyotsna)), false);
  assert.equal(canSeeMember(sparsh, person(sparsh)), true);
});

test("work is handed down the levels only", () => {
  assert.equal(canAssign(ashmit, person(jyotsna)), true);
  assert.equal(canAssign(jyotsna, person(sparsh)), true);
  assert.equal(canAssign(jyotsna, person(pankaj)), false); // Lead to Lead
  assert.equal(canAssign(jyotsna, person(abhishek)), false); // upward
  assert.equal(canAssign(pankaj, person(sparsh)), false); // not their department
  assert.equal(canAssign(sparsh, person(sparsh)), true);
  assert.equal(canAssign(sparsh, person(jyotsna)), false);
});

test("a Lead sets a Member's departments and roles; only a Founder sets anyone's", () => {
  assert.equal(canSetAccess(jyotsna, person(sparsh)), true);
  assert.equal(canSetAccess(jyotsna, person(pankaj)), false);
  assert.equal(canSetAccess(ashmit, person(jyotsna)), true);
  assert.equal(canSetAccess(sparsh, person(sparsh)), false);
  assert.equal(canEditPeople(ashmit), true);
  assert.equal(canEditPeople(jyotsna), false);
});

test("what each department's features are for", () => {
  assert.equal(runsClients(jyotsna), true);
  assert.equal(runsClients(pankaj), false);
  assert.equal(runsClients(ashmit), true);
  assert.equal(runsProduction(jyotsna), true);
  assert.equal(runsProduction(pankaj), false);
  assert.equal(worksTheBoard(sparsh), true);
  assert.equal(worksTheBoard(jyotsna), false);
});

test("kinds of work follow departments; clients are all visible except to a Member", () => {
  // Level 1 has no department, so no Production kinds
  assert.deepEqual(visibleTagWhere(ashmit), { OR: [{ teamId: null }, { teamId: { in: [] } }] });
  assert.deepEqual(visibleTagWhere(pankaj), { OR: [{ teamId: null }, { teamId: { in: [SALES.id] } }] });
  assert.equal(canEditTag(pankaj, { teamId: SALES.id }), true);
  assert.equal(canEditTag(pankaj, { teamId: PROD.id }), false);
  assert.equal(canEditTag(pankaj, { teamId: null }), false);
  assert.deepEqual(visibleClientWhere(jyotsna), { hiddenFrom: { none: { id: jyotsna.id } } });
  assert.deepEqual(visibleClientWhere(sparsh), { editors: { some: { id: sparsh.id } } });
});

test("the Clients area: hidden only from those whose one department is Sales", () => {
  assert.equal(seesClients(pankaj), false);
  assert.equal(seesClients({ ...pankaj, role: "employee" }), false);
  assert.equal(seesClients({ ...pankaj, departments: [SALES, CS] }), true);
  assert.equal(seesClients({ ...ashmit, departments: [SALES] }), true);
  assert.equal(seesClients(sparsh), true);
  assert.equal(seesClients(unplaced), true);
});

test("the two sides: Sales for Sales alone, Operations for the rest, both for Level 1, the developer and anyone in both", () => {
  assert.deepEqual(sidesOf(pankaj), ["sales"]);
  assert.deepEqual(sidesOf(jyotsna), ["ops"]);
  assert.deepEqual(sidesOf(sparsh), ["ops"]);
  assert.deepEqual(sidesOf(unplaced), ["ops"]);
  assert.deepEqual(sidesOf(ashmit), ["ops", "sales"]);
  assert.deepEqual(sidesOf({ ...jyotsna, email: "abhishek@easeus.media" }), ["ops", "sales"]);
  assert.deepEqual(sidesOf({ ...pankaj, departments: [SALES, CS] }), ["ops", "sales"]);
});

test("adding a portal, board or Leads tab: whoever builds, and Sales' Level 2 in Sales only", () => {
  assert.equal(addsPages(ashmit, SALES.id), true);
  assert.equal(addsPages(pankaj, SALES.id), true);
  assert.equal(addsPages({ ...pankaj, role: "employee" }, SALES.id), false);
  assert.equal(addsPages(pankaj, PROD.id), false);
  assert.equal(addsPages(jyotsna, SALES.id), false);
});

test("adding a stage: builders, and everyone in Sales at any level", () => {
  assert.equal(addsStages(ashmit, SALES.id), true);
  assert.equal(addsStages(pankaj, SALES.id), true);
  assert.equal(addsStages({ ...pankaj, role: "employee" }, SALES.id), true);
  assert.equal(addsStages({ ...pankaj, role: "employee" }, PROD.id), false);
  assert.equal(addsStages(jyotsna, SALES.id), false);
});

test("writing message templates: builders, and Sales' Level 2 in Sales only", () => {
  assert.equal(editsTemplates(ashmit, SALES.id), true);
  assert.equal(editsTemplates(pankaj, SALES.id), true);
  assert.equal(editsTemplates({ ...pankaj, role: "employee" }, SALES.id), false);
  assert.equal(editsTemplates(pankaj, PROD.id), false);
  assert.equal(editsTemplates(jyotsna, SALES.id), false);
});

test("Team work: Level 1 and anyone in Admin & Technical", () => {
  const AT = { id: "t-at", slug: "admin-technical" };
  assert.equal(seesTeamWork(ashmit), true);
  assert.equal(seesTeamWork(abhishek), true);
  assert.equal(seesTeamWork({ ...jyotsna, departments: [CS, AT] }), true);
  assert.equal(seesTeamWork({ ...sparsh, departments: [AT] }), true);
  assert.equal(seesTeamWork(jyotsna), false);
  assert.equal(seesTeamWork(pankaj), false);
  assert.equal(seesTeamWork(sparsh), false);
});

test("Sales' leads: Level 1 sees everyone's, anyone else only theirs, in every market", () => {
  // made-up people
  const one: Viewer = { id: "u-one", role: "core", email: "one@example.com", teamId: SALES.id, departments: [SALES] };
  const two: Viewer = { ...one, id: "u-two", email: "two@example.com" };
  const top: Viewer = { id: "u-top", role: "admin", email: "top@example.com", teamId: null, departments: [] };
  const lead = (assignedToId: string | null, team = "sales") => ({ assignedToId, board: { team: { slug: team } } });
  assert.equal(seesLead(one, lead(one.id)), true);
  assert.equal(seesLead(two, lead(one.id)), false);
  // Level 1's own, and nobody's, aren't theirs either
  assert.equal(seesLead(two, lead(top.id)), false);
  assert.equal(seesLead(two, lead(null)), false);
  // the developer has what Level 1 has, whatever their level
  for (const all of [top, { ...abhishek, role: "core" as const }]) for (const l of [lead(one.id), lead(null)]) assert.equal(seesLead(all, l), true);
  // another department's boards are shared by it
  assert.equal(seesLead(two, lead(top.id, "distribution")), true);
  // the same rule, asked of the database
  assert.deepEqual(leadWhere(top), {});
  assert.deepEqual(leadWhere(two), { OR: [{ assignedToId: two.id }, { board: { team: { slug: { not: "sales" } } } }] });
});
