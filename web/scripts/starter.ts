// The database a new local copy starts with (npm run setup runs "load"): the
// departments, roles, tags and Sales boards in starter.json, one sign-in, and
// sample people, clients, tasks and leads.
//   node --env-file=.env scripts/run.cjs scripts/starter.ts load
//   node --env-file=.env scripts/run.cjs scripts/starter.ts save
// "load" only ever fills an empty local database. "save" rewrites
// starter.json from this computer's, after the structure has changed. The
// repo is public: it takes the structure only, never people, clients, leads,
// emails, keys or the wording of the outreach messages.
import { execFileSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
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
      // the developer account: it sees everything, and can View as anyone
      prisma.user.create({ data: { name: "Developer", email: DEVELOPER, role: "core", passwordHash: hashPassword(password), team: { connect: { slug: "production" } } } }),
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

const host = new URL(process.env.DATABASE_URL ?? "").hostname;
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("This only works on a database on this computer.");
const mode = process.argv[3]; // argv[2] is this script, passed by run.cjs
await (mode === "load" ? load() : mode === "save" ? save() : Promise.reject(new Error("Say load or save.")));
await prisma.$disconnect();
