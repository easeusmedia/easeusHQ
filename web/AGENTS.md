<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Working as a team

`main` is the live site (app.easeus.media): every change to it deploys. The full guide is in ../README.md.

- **Keep to this computer's database.** Never connect to the live one, ask for its address or keys, or copy live data here. The one exception is the team list Abhishek sends (`easeus-people.json`, added with `npm run people <file>`): keep it outside the repo, and never commit it. `npm run setup` refuses any address that isn't local; don't work around that.
- **The repo is public.** Never commit keys, `.env`, or details of real people, clients or leads. That includes tests, screenshots and requests.
- **Only Abhishek approves.** Except for Ashmit's work (below), never push to `main`. Never approve your own request, use `gh pr merge --admin`, or add the `live database updated` label for a teammate. Don't change `.github/`, `vercel.json` or these rules unless Abhishek asked for it.
- **Keep everyone's work.** Never force-push or throw away changes you didn't make. If unsaved work or a conflict isn't clearly yours to settle, ask.

When a teammate says:

- **"Start a feature":** check that nothing is unsaved. Run `git fetch origin && git switch -c <short-name> --no-track origin/main`, then `npm run setup`. Keep one feature to a branch, and never use `dev`.
- **"Join the … feature":** check that nothing is unsaved. Run `git fetch origin && git switch <branch>`, then `git pull --ff-only` and `npm run setup`. Pull before each piece of work, and push after it.
- **"Send it for approval":**
  1. Commit only this feature's files. Run `git fetch origin && git merge origin/main`. Settle conflicts so both sides' work stays.
  2. Run `npm run setup`, `npm run lint`, `npm test` and `npm run build`, and fix what fails. Commit the fixes.
  3. Run `git push -u origin HEAD`. With no request yet, run `gh pr create --base main` with a title and a body that fills in `../.github/pull_request_template.md`. If there is one, the push updates it. Keep its description current.
  4. Give them the link.
- **"Is it approved?":** run `gh pr view --json url,reviewDecision,mergeStateStatus,statusCheckRollup,reviews`. Say whether it's approved, waiting or needs changes (and what they are), and whether the checks passed. Approved means `reviewDecision` is `APPROVED`. An empty value means approvals aren't turned on, so it isn't approved.
- **"Push live":** check approval as above. Go on only if it's `APPROVED`, every check passed, and the request is at your latest commit (`git status -sb` shows nothing unsaved or unpushed, and `gh pr view --json headRefOid` matches `git rev-parse HEAD`). If it's behind `main`, merge `origin/main`, push, wait for the checks, then check the approval again. Then:
  1. Run `gh pr merge --squash --delete-branch --match-head-commit "$(git rev-parse HEAD)"`.
  2. Get the new commit from `gh pr view <number> --json mergeCommit`. Check `gh api repos/easeusmedia/easeusHQ/commits/<sha>/status --jq .state` until it's `success`, and only then say it's live. On `failure`, the live site stays on its last version: say so, and tell Abhishek.

**Database changes** (`prisma/schema.prisma`): only add to it. New columns need to be optional or have a default, because the live site keeps running on the old code until the deploy finishes. Say yes to "Changes the database?" in the request. The Database check stays red until Abhishek has updated the live database and added the label. If the departments, roles, tags or boards that a new copy needs change, update `scripts/starter.json` too, with made-up data only.

**Ashmit's own work** needs no approval or request, and goes straight to `main`. This is only for Ashmit, on Ashmit's own computer: if you aren't sure who you're working with, ask. Start a feature the usual way. On Ashmit's "push live", follow these steps instead of the ones above:

1. Commit only this feature's files. Run `git fetch origin && git merge origin/main`. Settle conflicts so both sides' work stays.
2. Run `npm run setup`, `npm run lint`, `npm test` and `npm run build`. Commit any fixes. GitHub doesn't run its checks on a direct push, so don't push until all four pass.
3. Run `git fetch origin && git diff --name-only origin/main...HEAD`. If it lists `web/prisma/schema.prisma`, stop: Abhishek has to update the live database first. Go on only once Abhishek confirms that's done for these exact changes.
4. Run `git push origin HEAD:main`. Never force it. If it's refused because `main` has moved, go back to step 1. If it's refused by a rule, stop and tell Ashmit.
5. Check `gh api "repos/easeusmedia/easeusHQ/commits/$(git rev-parse HEAD)/status" --jq .state` until it's `success`, and only then say it's live. On `failure`, the live site stays on its last version: say so, and tell Abhishek.

**Abhishek's own work** stays on `dev`, and goes to `main` only when Abhishek says to push live. Teammates' features reach `main` first, so before that push: run `git fetch origin`, merge `origin/main` into `dev`, rerun the checks, and then run `git push origin dev:main`. Never force it.
