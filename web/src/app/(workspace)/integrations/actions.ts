"use server";

import { revalidatePath, updateTag } from "next/cache";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getRealViewer, getSessionUserId } from "@/lib/auth";
import { isAbhishekOrAdmin } from "@/lib/actingUser";
import { DRIVE_SETTINGS, driveSettings, folder, parentFolderId, saveDriveSettings } from "@/lib/drive";
import { FRAMEIO_SETTINGS, accounts, saveFrameioSettings, shareFiles, shareIdFrom } from "@/lib/frameio";
import { NOTION_SETTINGS, databaseIdFrom, databaseTitle, saveNotionSettings } from "@/lib/notion";
import { APIFY_SETTINGS } from "@/lib/apify";
import { CLAUDE_SETTINGS, checkClaudeKey } from "@/lib/claude";
import { AI_ADMIN_KEY, AI_BUDGET, readCostReport } from "@/lib/ai";
import { GMAIL_SETTINGS, SALES_GMAIL_SETTINGS } from "@/lib/gmail";
import { CALENDAR_SETTINGS, MEETINGS_TAG, MY_CALENDAR_APP, calendarAccount, canReadShared, sharedCalendarKey } from "@/lib/googleCalendar";
import { mcpPathFor, originOf } from "@/lib/mcp/oauth";
import { connectsClaude } from "@/lib/scope";

// Connecting the team's Google Drive, from inside the app rather than from
// deploy settings — see lib/drive.ts. Admin and Abhishek only: this is the
// company's Drive, and the connection uploads on their behalf.
async function requireAdmin() {
  const id = await getSessionUserId();
  const user = id ? await prisma.user.findUnique({ where: { id } }) : null;
  return user && isAbhishekOrAdmin(user) ? user : null;
}

export async function saveGoogleApp(clientId: string, clientSecret: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  if (!clientId.trim() || !clientSecret.trim()) return { error: "Both the client ID and secret are needed." };
  await saveDriveSettings({
    [DRIVE_SETTINGS.clientId]: clientId.trim(),
    [DRIVE_SETTINGS.clientSecret]: clientSecret.trim(),
  });
  revalidatePath("/integrations");
  return {};
}

// The Google app everyone's own calendar connects with (lib/googleCalendar MY_CALENDAR_APP)
export async function saveCalendarApp(clientId: string, clientSecret: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  if (!clientId.trim() || !clientSecret.trim()) return { error: "Both the client ID and secret are needed." };
  await saveDriveSettings({ [MY_CALENDAR_APP.clientId]: clientId.trim(), [MY_CALENDAR_APP.clientSecret]: clientSecret.trim() });
  revalidatePath("/integrations");
  return {};
}

// Someone's own calendar on their Home (lib/googleCalendar sharedCalendar):
// kept once the company's account can read it, ie it's shared with it
export async function addOwnCalendar(userId: string, address: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const email = address.trim().toLowerCase();
  if (!userId) return { error: "Pick who it's for." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter the calendar's email address." };
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!person) return { error: "That person isn't here any more." };
  const company = await calendarAccount();
  if (company === null) return { error: "Connect the company calendar first." };
  if (!(await canReadShared(email))) return { error: `${company || "The company account"} can't see that calendar yet. Share it with ${company || "the company account"} in Google Calendar first.` };
  await saveDriveSettings({ [sharedCalendarKey(userId)]: email });
  updateTag(MEETINGS_TAG);
  revalidatePath("/integrations");
  revalidatePath("/home");
  return {};
}
export async function removeOwnCalendar(userId: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  await saveDriveSettings({ [sharedCalendarKey(userId)]: null });
  updateTag(MEETINGS_TAG);
  revalidatePath("/integrations");
  revalidatePath("/home");
  return {};
}

// The Apify API tokens clients' public Instagram numbers are scraped with
// (Apify console → Settings → API & Integrations), pasted as a list and used
// in that order — each scrape goes to the first with credit left. Each is
// checked before it's kept; the list replaces the one before.
export async function saveApifyTokens(text: string): Promise<{ error?: string; saved?: number; rejected?: number }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const found = [...new Set(text.match(/apify_api_[A-Za-z0-9]+/g) ?? [])];
  if (!found.length) return { error: "No Apify tokens found. They start with apify_api_." };
  const ok = await Promise.all(
    found.map((t) => fetch(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(t)}`).then((r) => r.ok, () => false))
  );
  const valid = found.filter((_, i) => ok[i]);
  if (!valid.length) return { error: "Apify didn't accept any of those tokens." };
  await prisma.appSetting.upsert({
    where: { key: APIFY_SETTINGS.tokens },
    create: { key: APIFY_SETTINGS.tokens, value: JSON.stringify(valid) },
    update: { value: JSON.stringify(valid) },
  });
  await prisma.appSetting.deleteMany({ where: { key: APIFY_SETTINGS.token } });
  revalidatePath("/integrations");
  return { saved: valid.length, rejected: found.length - valid.length };
}

// The folder client folders are created in — pasted as a Drive link, which
// is what the browser's address bar gives you.
// Either of the two folders the app files things into. Checked before it's
// kept: the folder has to open with the connected account, or nothing
// changes — this used to save the pasted id first and check afterwards, so a
// bad paste replaced a working folder with a broken one.
const FOLDERS = {
  raw: [DRIVE_SETTINGS.folderId, DRIVE_SETTINGS.folderName],
  exports: [DRIVE_SETTINGS.exportsFolderId, DRIVE_SETTINGS.exportsFolderName],
} as const;

export async function saveDriveFolder(which: keyof typeof FOLDERS, link: string): Promise<{ error?: string; name?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const id = link.trim().match(/[-\w]{25,}/)?.[0];
  if (!id) return { error: "That doesn't look like a Drive folder link." };
  try {
    const { driveFileName } = await import("@/lib/drive");
    const name = await driveFileName(id);
    const [idKey, nameKey] = FOLDERS[which];
    await saveDriveSettings({ [idKey]: id, [nameKey]: name });
    revalidatePath("/integrations");
    return { name };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't open that folder." };
  }
}

export async function saveBrandAssetsName(name: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const clean = name.trim().replace(/[\\/]/g, " ");
  if (!clean) return { error: "Give the folder a name." };
  await saveDriveSettings({ [DRIVE_SETTINGS.brandAssetsName]: clean });
  revalidatePath("/integrations");
  return {};
}

// Either Notion database the app works against. Checked the same way: it has
// to be a database the Notion connection can actually read.
export async function saveNotionDatabase(which: "tasks" | "clients", link: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const id = databaseIdFrom(link);
  if (!id) return { error: "That doesn't look like a Notion database link." };
  try {
    const title = await databaseTitle(id);
    await saveNotionSettings(
      which === "tasks"
        ? { [NOTION_SETTINGS.taskDatabaseId]: id, [NOTION_SETTINGS.taskDatabaseName]: title }
        : { [NOTION_SETTINGS.clientDatabaseId]: id, [NOTION_SETTINGS.clientDatabaseName]: title }
    );
    revalidatePath("/integrations");
    return {};
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    return {
      error: /could not find|not shared|unauthorized|restricted/i.test(message)
        ? "Notion can't see that database. Share it with the Easeus HQ integration first."
        : message || "Couldn't open that database.",
    };
  }
}

export async function disconnectGoogle(): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  await saveDriveSettings({
    [DRIVE_SETTINGS.refreshToken]: null,
    [DRIVE_SETTINGS.account]: null,
  });
  revalidatePath("/integrations");
  return {};
}

// A folder made in the real parent, then removed — proof the whole path
// works before a client ever uses it.
export async function testDrive(): Promise<{ ok?: string; error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can do that." };
  try {
    const parent = await parentFolderId();
    const made = await folder("Easeus HQ connection test", parent);
    const { deleteFile } = await import("@/lib/drive");
    await deleteFile(made.id);
    const settings = await driveSettings();
    return { ok: `Working. Files will land in ${settings[DRIVE_SETTINGS.folderName] ?? "the chosen folder"}.` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That didn't work." };
  }
}

// ---- Frame.io ----
//
// Same admin bar as the Drive connection above, and the same shape: consent
// happens in the browser, everything lasting is kept server-side.

export async function listFrameioAccounts(): Promise<{ accounts?: { id: string; name: string }[]; error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  try {
    return { accounts: await accounts() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't reach Frame.io." };
  }
}

export async function chooseFrameioAccount(accountId: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const known = await accounts().catch(() => []);
  const chosen = known.find((a) => a.id === accountId);
  if (!chosen) return { error: "That isn't one of this login's accounts." };
  await saveFrameioSettings({ [FRAMEIO_SETTINGS.accountId]: accountId, [FRAMEIO_SETTINGS.accountName]: chosen.name });
  revalidatePath("/integrations");
  return {};
}

export async function disconnectFrameio(): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  // the app's own credentials stay; only the connection goes
  await saveFrameioSettings({
    [FRAMEIO_SETTINGS.refreshToken]: null,
    [FRAMEIO_SETTINGS.account]: null,
    [FRAMEIO_SETTINGS.accountId]: null,
  });
  revalidatePath("/integrations");
  return {};
}

// Proves the whole path end to end, against work we actually hold: take a
// task's review link, resolve the share, and report what's inside it.
export async function testFrameio(): Promise<{ ok?: string; error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can do that." };
  try {
    const task = await prisma.task.findFirst({
      where: { frameioLink: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { title: true, frameioLink: true },
    });
    if (!task?.frameioLink) return { error: "No task here has a Frame.io link to test with." };

    const shareId = await shareIdFrom(task.frameioLink);
    if (!shareId) return { error: `Couldn't find a share for ${task.frameioLink}.` };

    const files = await shareFiles(shareId);
    if (files.length === 0) return { error: `Reached Frame.io, but "${task.title}" has no files in its share.` };
    const f = files[0];
    const mb = f.size ? `${(f.size / 1024 / 1024).toFixed(0)}MB` : "size unknown";
    return { ok: `Working. "${task.title}" → ${f.name} (${mb}${f.ready ? "" : ", still transcoding"}).` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "That didn't work." };
  }
}

// The Anthropic API key the contract assistant runs on, checked first
export async function saveClaudeKey(key: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const k = key.trim();
  if (!k.startsWith("sk-ant-")) return { error: "That isn't an Anthropic API key. They start with sk-ant-." };
  if (!(await checkClaudeKey(k))) return { error: "Anthropic didn't accept that key." };
  await prisma.appSetting.upsert({ where: { key: CLAUDE_SETTINGS.key }, create: { key: CLAUDE_SETTINGS.key, value: k }, update: { value: k } });
  revalidatePath("/integrations");
  return {};
}

// Drops a Gmail connection: contract tracking's, or the sales inbox's
export async function disconnectGmail(inbox: "contracts" | "sales" = "contracts"): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const keys = inbox === "sales" ? SALES_GMAIL_SETTINGS : GMAIL_SETTINGS;
  await prisma.appSetting.deleteMany({ where: { key: { in: Object.values(keys) } } });
  revalidatePath("/integrations");
  return {};
}

// Drops the Google Calendar connection Home reads meetings with
export async function disconnectCalendar(): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  await prisma.appSetting.deleteMany({ where: { key: { in: [CALENDAR_SETTINGS.refreshToken, CALENDAR_SETTINGS.account] } } });
  revalidatePath("/integrations");
  return {};
}

// An Admin API key, only to read the account's monthly cost so the spend
// line and the limit count everything on the account. Checked by reading
// the report before it's kept; clearing it goes back to this app's own count.
export async function saveClaudeAdminKey(key: string): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  const k = key.trim();
  if (!k) {
    await prisma.appSetting.deleteMany({ where: { key: { in: [AI_ADMIN_KEY, "ai.accountSpend"] } } });
    revalidatePath("/integrations");
    return {};
  }
  if (!k.startsWith("sk-ant-admin")) return { error: "That isn't an Admin API key. They start with sk-ant-admin." };
  try {
    await readCostReport(k);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Anthropic didn't accept that key." };
  }
  await prisma.appSetting.upsert({ where: { key: AI_ADMIN_KEY }, create: { key: AI_ADMIN_KEY, value: k }, update: { value: k } });
  await prisma.appSetting.deleteMany({ where: { key: "ai.accountSpend" } });
  revalidatePath("/integrations");
  return {};
}

// The monthly limit every Claude call is checked against
export async function saveAiBudget(usd: number): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: "Only an admin can change this." };
  if (!Number.isFinite(usd) || usd <= 0 || usd > 10000) return { error: "Give a limit in dollars, above zero." };
  const value = String(Math.round(usd * 100) / 100);
  await prisma.appSetting.upsert({ where: { key: AI_BUDGET }, create: { key: AI_BUDGET, value }, update: { value } });
  revalidatePath("/integrations");
  return {};
}

// Your Claude, connected to the app (MCP, app/api/mcp, lib/mcp): your own
// address to paste into Claude, which then signs you in (OAuth) and gets a
// key of its own. From Integrations or Account (19 Oct 2026), always
// as the person really signed in, for those who may connect (connectsClaude).
async function connector() {
  const me = await getRealViewer();
  return me && connectsClaude(me) ? me : null;
}

export async function myClaudeConnection(): Promise<{ url: string; active: { createdAt: string; lastUsedAt: string | null } | null } | null> {
  const me = await connector();
  if (!me) return null;
  const c = await prisma.connection.findFirst({ where: { userId: me.id, revokedAt: null }, orderBy: { createdAt: "desc" }, select: { createdAt: true, lastUsedAt: true } });
  return { url: `${originOf(await headers())}${mcpPathFor(me.email)}`, active: c ? { createdAt: c.createdAt.toISOString(), lastUsedAt: c.lastUsedAt?.toISOString() ?? null } : null };
}

// every Claude they connected loses its key
export async function turnOffClaudeConnection(): Promise<{ error?: string }> {
  const me = await connector();
  if (!me) return { error: "Only Level 1, and Level 2 in Sales, can connect Claude." };
  await prisma.connection.updateMany({ where: { userId: me.id, revokedAt: null }, data: { revokedAt: new Date() } });
  revalidatePath("/integrations");
  return {};
}
