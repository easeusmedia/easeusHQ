// The database a new local copy starts with (npm run setup runs "load"): the
// departments, roles, tags and Sales boards in starter.json, one sign-in, and
// sample people, clients, tasks and leads.
//   node --env-file=.env scripts/run.cjs scripts/starter.ts load
//   node --env-file=.env scripts/run.cjs scripts/starter.ts save
//   node --env-file=.env scripts/run.cjs scripts/starter.ts save-people <file>
//   npm run people <file>
// "load" only ever fills an empty local database. "save" rewrites
// starter.json from this computer's, after the structure has changed. The
// repo is public: it takes the structure only, never people, clients, leads,
// emails, keys or the wording of the outreach messages.
// "save-people" writes the current team to a file to send privately, never to
// git: names, work emails, levels, departments and roles only. "npm run
// people" adds them to a local copy, or brings those already there into line.
// No password is in the file: anyone it adds signs in with LOCAL_PASSWORD.
import { execFileSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
import type { EmploymentStatus, Role } from "@prisma/client";
import { hashPassword } from "@/lib/password";
import { prisma } from "@/lib/prisma";
import { DEVELOPER } from "@/lib/scope";

const FILE = "scripts/starter.json";

async function save() {
  const all = { orderBy: { id: "asc" } } as const;
  const starter = {
    teams: await prisma.team.findMany(all),
    jobTitles: await prisma.jobTitle.findMany(all),
    taskTags: await prisma.taskTag.findMany(all),
    spaces: await prisma.space.findMany({ ...all, omit: { createdById: true, createdAt: true } }),
    stages: await prisma.boardStage.findMany(all),
    fields: await prisma.boardField.findMany(all),
    options: await prisma.fieldOption.findMany(all),
    messages: (await prisma.stageMessage.findMany({ ...all, omit: { updatedAt: true } })).map((m) => ({
      ...m,
      subject: m.subject && "Sample subject",
      body: m.body && "Hi {{first_name}},\n\nThis is a sample message.",
      note: "",
    })),
  };
  writeFileSync(FILE, JSON.stringify(starter, null, 1) + "\n");
  console.log(`Saved ${FILE}:`, Object.entries(starter).map(([k, v]) => `${v.length} ${k}`).join(", "));
}

async function load() {
  if (!(await prisma.team.count()) && !(await prisma.user.count())) {
    const password = process.env.LOCAL_PASSWORD;
    if (!password) throw new Error("LOCAL_PASSWORD isn't in web/.env. Add one (it's only for this computer), then run npm run setup again.");
    const s = JSON.parse(readFileSync(FILE, "utf8"));
    await prisma.$transaction([
      prisma.team.createMany({ data: s.teams }),
      prisma.jobTitle.createMany({ data: s.jobTitles }),
      prisma.taskTag.createMany({ data: s.taskTags }),
      prisma.space.createMany({ data: s.spaces }),
      prisma.boardStage.createMany({ data: s.stages }),
      prisma.boardField.createMany({ data: s.fields }),
      prisma.fieldOption.createMany({ data: s.options }),
      prisma.stageMessage.createMany({ data: s.messages }),
      // the developer account: it sees everything, and can View as anyone; in
      // every department, as the kinds of work it can pick go by department
      prisma.user.create({ data: { name: "Developer", email: DEVELOPER, role: "core", passwordHash: hashPassword(password), team: { connect: { slug: "production" } }, departments: { connect: s.teams.map((t: { id: string }) => ({ id: t.id })) } } }),
    ]);
    console.log("Added the departments, roles, tags and boards.");
  }
  // by itself, so a set-up stopped halfway carries on from here
  if (!(await prisma.client.count())) {
    for (const args of [["scripts/test-data.ts", "add"], ["scripts/test-leads.ts"]]) {
      execFileSync(process.execPath, ["--env-file=.env", "scripts/run.cjs", ...args], { stdio: "inherit" });
    }
  }
}

type Person = { name: string; email: string; role: Role; employment: EmploymentStatus; position: string | null; team: { slug: string } | null; departments: { slug: string }[]; roles: { name: string }[] };

async function savePeople(file: string) {
  const people = await prisma.user.findMany({
    where: { employment: { not: "former" } },
    orderBy: { createdAt: "asc" },
    select: { name: true, email: true, role: true, employment: true, position: true, team: { select: { slug: true } }, departments: { select: { slug: true } }, roles: { select: { name: true } } },
  });
  writeFileSync(file, JSON.stringify(people, null, 1) + "\n", { mode: 0o600 });
  console.log(`Saved ${people.length} people to ${file}. Send it privately.`);
}

async function loadPeople(file: string) {
  const password = process.env.LOCAL_PASSWORD;
  if (!password) throw new Error("LOCAL_PASSWORD isn't in web/.env, so nothing was changed. This is for a copy made with npm run setup.");
  const people: Person[] = JSON.parse(readFileSync(file, "utf8"));
  // all or none; someone already there keeps their password
  await prisma.$transaction(
    people.map(({ email, name, role, employment, position, team, departments, roles }) => {
      const about = { name, role, employment, position };
      return prisma.user.upsert({
        where: { email },
        create: { ...about, email, passwordHash: hashPassword(password), team: team ? { connect: team } : undefined, departments: { connect: departments }, roles: { connect: roles } },
        update: { ...about, team: team ? { connect: team } : { disconnect: true }, departments: { set: departments }, roles: { set: roles } },
      });
    }),
  );
  console.log(`Ready: ${people.map((p) => p.name).join(", ")}.\nSign in with any of their emails. The password is LOCAL_PASSWORD in web/.env.`);
}

const host = new URL(process.env.DATABASE_URL ?? "").hostname;
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("This only works on a database on this computer.");
const [mode, file] = process.argv.slice(3); // argv[2] is this script, passed by run.cjs
if (mode === "load") await load();
else if (mode === "save") await save();
else if (mode === "people" && file) await loadPeople(file);
else if (mode === "save-people" && file) await savePeople(file);
else throw new Error("Say load, save, people <file> or save-people <file>.");
await prisma.$disconnect();
