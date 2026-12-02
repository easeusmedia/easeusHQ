import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getViewer } from "@/lib/viewer";
import { isAbhishekOrAdmin } from "@/lib/actingUser";
import { DRIVE_SETTINGS, brandAssetsName, driveSettings } from "@/lib/drive";
import { NOTION_SETTINGS, clientDatabaseId, notionSettings, taskDatabaseId } from "@/lib/notion";
import { NotionIntegration } from "./NotionIntegration";
import { DriveIntegration } from "./DriveIntegration";
import { FRAMEIO_SETTINGS, frameioAlive, frameioSettings } from "@/lib/frameio";
import { FrameioIntegration } from "./FrameioIntegration";
import { AnalyticsIntegration } from "./AnalyticsIntegration";
import { apifyAccount, apifyTokens } from "@/lib/apify";
import { ClaudeIntegration } from "./ClaudeIntegration";
import { ClaudeConnection } from "./ClaudeConnection";
import { myClaudeConnection } from "./actions";
import { GmailIntegration } from "./GmailIntegration";
import { CalendarIntegration } from "./CalendarIntegration";
import { calendarAccount, myCalendarApp, SHARED_CALENDAR_PREFIX } from "@/lib/googleCalendar";
import { getRealUserId } from "@/lib/auth";
import { gmailAccount, gmailCanSend } from "@/lib/gmail";
import { claudeKey } from "@/lib/claude";
import { AI_ADMIN_KEY, aiSpend } from "@/lib/ai";

export const dynamic = "force-dynamic";

// Where the app is joined up to everything outside it, and every value that
// connection depends on — folders, databases, the Frame.io account — so any
// of them can be pointed somewhere new from here rather than in code.
export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; error?: string; frameio?: string }>;
}) {
  const { connected, error, frameio } = await searchParams;
  const user = await getViewer();
  if (!user) redirect("/login");
  if (!isAbhishekOrAdmin(user)) redirect("/board");

  // every connection's settings side by side: nothing here waits on anything
  // else, and the Apify accounts are a call out to Apify each
  // their own calendar: only when it's really them, not Level 1 looking as someone
  const realId = await getRealUserId();
  const myCalendar = realId === user.id ? await calendarAccount(user.id) : null;
  const calendarApp = await myCalendarApp();
  // own calendars an admin added, and who they can be added for
  const [sharedRows, people] = await Promise.all([
    prisma.appSetting.findMany({ where: { key: { startsWith: SHARED_CALENDAR_PREFIX } } }),
    prisma.user.findMany({ where: { employment: { not: "former" } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const ownCalendars = sharedRows.flatMap((r) => {
    const p = people.find((x) => x.id === r.key.slice(SHARED_CALENDAR_PREFIX.length));
    return p ? [{ id: p.id, name: p.name, email: r.value }] : [];
  });
  const [settings, fio, notion, brandAssets, taskDb, clientDb, apify, claude, aiAdmin, spend, gmail, salesGmail, calendar, gmailSends, connection] = await Promise.all([
    driveSettings(),
    // Connected only while Adobe still takes it (a stored token can be dead)
    Promise.all([frameioSettings(), frameioAlive()]).then(([s, alive]) => (alive ? s : { ...s, [FRAMEIO_SETTINGS.refreshToken]: "" })),
    notionSettings(),
    brandAssetsName(),
    taskDatabaseId(),
    clientDatabaseId(),
    // each Apify account's name and credit left — never the tokens themselves
    apifyTokens().then((tokens) => Promise.all(tokens.map((t) => apifyAccount(t).catch(() => null)))),
    claudeKey(),
    prisma.appSetting.findUnique({ where: { key: AI_ADMIN_KEY } }),
    aiSpend(),
    gmailAccount(),
    gmailAccount("sales"),
    calendarAccount(),
    gmailCanSend(),
    // your Claude's connection to the app (MCP): the address and whether
    // it's on. Yours even while looking as someone: its button changes only yours
    myClaudeConnection(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Integrations</h1>
        <p className="mt-1 text-sm text-muted">The services Easeus HQ connects to.</p>
      </div>

      <div className="columns-1 gap-4 xl:columns-2">

      <DriveIntegration
        hasApp={!!settings[DRIVE_SETTINGS.clientId] && !!settings[DRIVE_SETTINGS.clientSecret]}
        account={settings[DRIVE_SETTINGS.account] ?? null}
        connected={!!settings[DRIVE_SETTINGS.refreshToken]}
        folderName={settings[DRIVE_SETTINGS.folderName] ?? null}
        folderId={settings[DRIVE_SETTINGS.folderId] ?? null}
        exportsName={settings[DRIVE_SETTINGS.exportsFolderName] ?? null}
        exportsId={settings[DRIVE_SETTINGS.exportsFolderId] ?? null}
        brandAssets={brandAssets}
        clientId={settings[DRIVE_SETTINGS.clientId] ?? ""}
        justConnected={connected === "1"}
        problem={error ?? null}
      />

      <FrameioIntegration
        hasApp={!!fio[FRAMEIO_SETTINGS.clientId] && !!fio[FRAMEIO_SETTINGS.clientSecret]}
        connected={!!fio[FRAMEIO_SETTINGS.refreshToken]}
        account={fio[FRAMEIO_SETTINGS.account] ?? null}
        accountId={fio[FRAMEIO_SETTINGS.accountId] ?? null}
        accountName={fio[FRAMEIO_SETTINGS.accountName] ?? null}
        clientId={fio[FRAMEIO_SETTINGS.clientId] ?? ""}
        justConnected={frameio === "1"}
      />

      <ClaudeIntegration
        ending={claude?.slice(-4) ?? null}
        adminEnding={aiAdmin?.value.slice(-4) ?? null}
        spend={spend}
      />

      {connection && <ClaudeConnection url={connection.url} active={connection.active} />}

      <GmailIntegration account={gmail} canSend={gmailSends} clientId={settings[DRIVE_SETTINGS.clientId] ?? ""} />
      <GmailIntegration inbox="sales" account={salesGmail} clientId={settings[DRIVE_SETTINGS.clientId] ?? ""} />

      <CalendarIntegration account={calendar} clientId={settings[DRIVE_SETTINGS.clientId] ?? ""} mine={myCalendar} calendarApp={!!calendarApp?.own} own={ownCalendars} people={people} />

      <AnalyticsIntegration apifyAccounts={apify.map((a) => a ?? { username: "Not accepted", left: null })} />

      <NotionIntegration
        tasks={{ id: taskDb, name: notion[NOTION_SETTINGS.taskDatabaseName] ?? null }}
        clients={{ id: clientDb, name: notion[NOTION_SETTINGS.clientDatabaseName] ?? null }}
      />
      </div>
    </div>
  );
}
