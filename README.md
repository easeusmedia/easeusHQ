# Easeus HQ

The app at app.easeus.media. `main` is the live site: anything that reaches it is live within a few minutes. Everyone builds on their own computer. Abhishek and Ashmit can push straight to `main`. Everyone else's features need Abhishek's approval first.

## Set up your copy (once)

1. Install [Node 24](https://nodejs.org), [Git](https://git-scm.com/downloads), [GitHub CLI](https://cli.github.com), [Postgres](https://postgresapp.com) and [Claude Code](https://claude.com/claude-code). Open Postgres and press **Initialize**. On Windows, use the [PostgreSQL installer](https://www.postgresql.org/download/windows/).
2. Send Abhishek your GitHub username, then accept the invitation GitHub emails you.
3. Run these one at a time, with your own name and email. Use your GitHub noreply email (GitHub > Settings > Emails), because the repo is public:

```bash
gh auth login
```

```bash
git config --global user.name "Your name"
```

```bash
git config --global user.email "your-github-noreply-email"
```

```bash
gh repo clone easeusmedia/easeusHQ
```

```bash
cd easeusHQ/web
```

```bash
npm run setup
```

```bash
npm run dev
```

On Windows, the first `npm run setup` stops because it can't sign in to Postgres. Put your Postgres password into both addresses in `web/.env`, as its message shows, then run it again.

4. Open http://localhost:3000. The sign-in is `abhishek@easeus.media`, and the password is `LOCAL_PASSWORD` in `web/.env`. That account exists only on your computer.

**Same people as the team (optional):** save the `easeus-people.json` file Abhishek sends you privately, then run `npm run people <path to the file>`. Everyone it adds uses your `LOCAL_PASSWORD`. Never put the file on GitHub.

Your copy has sample people, clients, tasks and leads. Nothing you do in it reaches the live site. Drive, Gmail, Frame.io, Notion and the AI features aren't connected in it.

## Each feature

Open Claude Code in the `easeusHQ/web` folder and say:

| Say | What happens |
|---|---|
| **Start a feature: …** | It gets the latest live version and gives your feature its own branch |
| **Send it for approval** | It adds the latest live changes, runs the checks, and sends Abhishek the request |
| **Is it approved?** | It tells you if it's approved, still waiting, or needs changes, and if the checks passed |
| **Push live** | It goes live only if it's approved and the checks passed. If not, GitHub refuses |

**Ashmit:** your work doesn't need approval. When it's ready, say **Push live**. Claude adds the latest live changes, runs the checks on your computer, then pushes straight to `main`. If it changes the database, Abhishek updates the live database first.

For everyone else, if you change anything after it's approved, it needs approving again. To work on one feature together, say **Join the … feature**: you both use the same branch.

Claude follows the steps in [web/AGENTS.md](web/AGENTS.md).

## Approving a feature (Abhishek)

1. In the `web` folder, run `npm run review` to see the features, then `npm run review <feature>`. It opens at http://127.0.0.1:3001, in a separate folder with sample data, so your own copy stays as it is. This sign-in is in that folder's `web/.env`.
2. Open the request on GitHub. Under **Files changed**, choose **Approve** or **Request changes**.
3. If the **Database** check is red, the feature changes the database. Once you're happy with it, first add its changes to the live database, then add the label `live database updated` to the request, and then approve it. Only add to the live database. Renaming or removing anything there breaks the live site.

## Turn approvals on (the GitHub owner, once)

Do this after these files are on `main`. Until step 1 is done, anyone you invite can push straight to the live site.

1. GitHub > the repo > **Settings > Rules > Rulesets > New ruleset > Import a ruleset**. Choose [.github/live-needs-approval.json](.github/live-needs-approval.json). That file lets only the repo's owner go around the rule, so add Ashmit to its **Bypass list**, or it will block Ashmit's direct pushes. Then choose **Create**.
2. Vercel > the project > **Settings > Git > Ignored Build Step**: choose **Only build production**. `web/vercel.json` already turns off builds for other branches. This also covers a branch that changes that file, so a feature can't run on the live database before it's approved.
3. GitHub > the repo > **Issues > Labels > New label**: `live database updated`.
4. GitHub > the repo > **Settings > Collaborators > Add people**: add each teammate.
