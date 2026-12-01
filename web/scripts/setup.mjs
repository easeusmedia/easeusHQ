// Makes this folder a working local copy: npm run setup
// It gets its own settings (.env) and its own database with sample data:
// nothing live, and no keys. Run it again any time, for example after
// switching to another feature: it installs what's new and brings the tables
// up to date, and leaves your settings and data as they are.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";

const stop = (why) => {
  console.error(`\n${why}\n`);
  process.exit(1);
};
const node = (args, why = "Set-up stopped: the reason is just above. Fix it, then run npm run setup again.") => {
  try {
    execFileSync(process.execPath, args, { stdio: "inherit" });
  } catch {
    stop(why);
  }
};

if (Number(process.versions.node.split(".")[0]) < 24) stop("This needs Node 24 or newer. Install it from nodejs.org, then run npm run setup again.");
if (!process.env.npm_execpath) stop("Run this as: npm run setup");

if (!existsSync(".env")) {
  const db = process.env.DATABASE_URL ?? `postgresql://${encodeURIComponent(userInfo().username)}@localhost:5432/easeus_dev`;
  const secret = (bytes) => randomBytes(bytes).toString("hex");
  writeFileSync(
    ".env",
    `# This computer's own copy. Never put a live address or key here.\nDATABASE_URL="${db}"\nDIRECT_URL="${db}"\nSESSION_SECRET="${secret(32)}"\n# The local sign-in's password (abhishek@easeus.media, this computer only)\nLOCAL_PASSWORD="${secret(6)}"\n`,
    { mode: 0o600 },
  );
  console.log("Made web/.env for this computer.");
}
process.loadEnvFile(".env");
for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const at = URL.parse(process.env[name] ?? "")?.hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(at)) stop(`${name} in web/.env isn't a database on this computer, so nothing was changed.`);
}

node([process.env.npm_execpath, "install", "--no-audit", "--no-fund"]);
node(
  ["node_modules/prisma/build/index.js", "db", "push"],
  "The database couldn't be set up; the reason is just above.\n" +
    "If it can't reach the server or sign in: on a Mac, open Postgres.app and press Initialize or Start. On Windows, put your Postgres password into both addresses in web/.env (postgresql://postgres:YOUR-PASSWORD@localhost:5432/easeus_dev). Then run npm run setup again.\n" +
    "If it warns about losing data, this copy's tables differ from this feature's. Ask before accepting.",
);
node(["--env-file=.env", "scripts/run.cjs", "scripts/starter.ts", "load"]);

console.log("\nYour copy is ready. Start it with: npm run dev, then open http://localhost:3000");
if (process.env.LOCAL_PASSWORD) console.log("Sign in as abhishek@easeus.media. The password is LOCAL_PASSWORD in web/.env.");
