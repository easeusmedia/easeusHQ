// Opens a teammate's feature on this computer, to try before approving it:
//   npm run review              the features that can be opened
//   npm run review <feature>    opens one at http://127.0.0.1:3001
// It runs in its own folder beside this one, on its own sample database
// (easeus_review), so your copy, your data and your keys aren't touched, and
// yours can stay open. A different address from localhost, so your sign-in
// there stays too. Only people with access to the repo can add a branch, so
// this never runs a stranger's code.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const stop = (why) => {
  console.error(`\n${why}\n`);
  process.exit(1);
};
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

git("fetch", "--quiet", "--prune", "origin");
const branches = git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin").split("\n").filter((b) => !["HEAD", "main", "dev"].includes(b));
const name = process.argv[2];
if (!branches.includes(name)) stop(`${name ? `There's no feature called "${name}".\n` : ""}${branches.length ? `Features you can open:\n${branches.map((b) => `  npm run review ${b}`).join("\n")}` : "No features are waiting."}`);

// the first folder git lists is the main copy, even when run from another
const root = git("worktree", "list", "--porcelain").split("\n")[0].replace("worktree ", "");
const dir = join(dirname(root), `${basename(root)} review`);
const at = git("rev-parse", `refs/remotes/origin/${name}`);
if (existsSync(dir)) git("-C", dir, "checkout", "--quiet", "--force", "--detach", at);
else {
  git("worktree", "prune");
  git("worktree", "add", "--quiet", "--detach", dir, at);
}
if (git("diff", "--name-only", `refs/remotes/origin/main...${at}`, "--", ":(top)web/prisma/schema.prisma")) {
  console.log("\nThis feature changes the database. Update the live database before it goes live (see README.md).\n");
}

if (existsSync(".env")) process.loadEnvFile(".env");
const db = URL.parse(process.env.DATABASE_URL ?? "");
if (!db) stop("Run npm run setup first.");
db.pathname = "/easeus_review";
// only what a program needs to run: none of this copy's settings or keys
const { PATH, HOME, USER, LANG, TMPDIR, SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP } = process.env;
const env = { PATH, HOME, USER, LANG, TMPDIR, SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, DATABASE_URL: db.href, DIRECT_URL: db.href };
const run = (...args) => execFileSync(process.execPath, args, { cwd: join(dir, "web"), env, stdio: "inherit" });
try {
  run(process.env.npm_execpath, "run", "setup");
  console.log(`\nOpening "${name}" at http://127.0.0.1:3001 (press Ctrl C to close it). Its sign-in is in ${join(dir, "web", ".env")}\n`);
  run("node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", "3001");
} catch {
  process.exit(1); // its own message is already above
}
