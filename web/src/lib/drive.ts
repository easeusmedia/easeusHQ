import { createSign } from "crypto";
import { prisma } from "./prisma";
import { deliveryRenames, isTypeFolder, matchFolder, normalizeFolderName, projectFolderScore, typeFolder } from "./driveNames";

// Uploading to the company's Google Drive.
//
// Two ways to authenticate, in this order:
//
//  1. The team's own Google account, connected once from Settings →
//     Integrations. Files are created by that account and live in its Drive
//     ("My Drive / Current Projects / Raw Files"), which is where the team
//     already keeps client work.
//
//  2. A service account key in the deploy settings
//     (GOOGLE_SERVICE_ACCOUNT_JSON + DRIVE_PARENT_FOLDER_ID). This only
//     works for a shared drive: a service account owns no storage of its
//     own, so Google refuses anything it would have to store in My Drive.
//
// With neither, `driveConfigured()` is false and the onboarding form asks
// clients for a link instead of taking files — nothing breaks, the upload
// step simply isn't offered yet.
//
// Deliberately no googleapis dependency: a signed JWT (or a refresh token)
// and three REST calls is the whole of what's needed, against a library that
// would add tens of megabytes to every deploy.

export const DRIVE_SETTINGS = {
  clientId: "google.clientId",
  clientSecret: "google.clientSecret",
  refreshToken: "google.refreshToken",
  account: "google.account",
  folderId: "google.folderId",
  folderName: "google.folderName",
  // where finished work goes, as opposed to what clients send in
  exportsFolderId: "google.exportsFolderId",
  exportsFolderName: "google.exportsFolderName",
  // the folder inside each client's own that their onboarding uploads go in
  brandAssetsName: "google.brandAssetsName",
} as const;

export async function brandAssetsName(): Promise<string> {
  return (await driveSettings())[DRIVE_SETTINGS.brandAssetsName] || "Brand assets";
}

export async function driveSettings(): Promise<Record<string, string>> {
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: "google." } } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function saveDriveSettings(values: Record<string, string | null>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === null) await prisma.appSetting.deleteMany({ where: { key } });
    else await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
}

type ServiceAccount = { client_email: string; private_key: string };

function credentials(): ServiceAccount | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ServiceAccount;
    if (!parsed.client_email || !parsed.private_key) return null;
    // a key pasted through a shell or an .env file often arrives with its
    // newlines escaped
    return { ...parsed, private_key: parsed.private_key.replace(/\\n/g, "\n") };
  } catch {
    return null;
  }
}

// Connected one way or the other, and told where to put things.
export async function driveConfigured(): Promise<boolean> {
  const settings = await driveSettings();
  if (settings[DRIVE_SETTINGS.refreshToken] && settings[DRIVE_SETTINGS.folderId]) return true;
  return !!credentials() && !!process.env.DRIVE_PARENT_FOLDER_ID;
}

// Where client folders are created: whatever was picked when Drive was
// connected, else the folder named in the deploy settings.
export async function parentFolderId(): Promise<string> {
  const settings = await driveSettings();
  const id = settings[DRIVE_SETTINGS.folderId] ?? process.env.DRIVE_PARENT_FOLDER_ID;
  if (!id) throw new Error("No Drive folder is set for new clients.");
  return id;
}

// An access token for the team's own Google account, from the refresh token
// saved when they connected it. Refresh tokens don't expire in normal use,
// so this is the whole of the flow at upload time.
async function userToken(): Promise<string | null> {
  const settings = await driveSettings();
  const refresh = settings[DRIVE_SETTINGS.refreshToken];
  const id = settings[DRIVE_SETTINGS.clientId];
  const secret = settings[DRIVE_SETTINGS.clientSecret];
  if (!refresh || !id || !secret) return null;
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error_description ?? "Google wouldn't refresh the connection.");
  cached = { token: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

const base64url = (input: Buffer | string) =>
  Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Google's service-account flow: sign a claim set with the key, trade it for
// an access token. Tokens last an hour; one upload run reuses the same one.
let cached: { token: string; expires: number } | null = null;

async function accessToken(): Promise<string> {
  const asUser = await userToken();
  if (asUser) return asUser;
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const key = credentials();
  if (!key) throw new Error("Google Drive isn't connected.");

  const now = Math.floor(Date.now() / 1000);
  const claim = {
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claim))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key);
  const assertion = `${unsigned}.${base64url(signature)}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error_description ?? "Google wouldn't issue a token.");
  cached = { token: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

async function driveFetch(path: string, init: RequestInit) {
  const res = await fetch(`https://www.googleapis.com/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await accessToken()}`, ...init.headers },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Drive said ${res.status}.`);
  return body;
}

// supportsAllDrives everywhere, so a shared (team) drive works the same as
// a folder in My Drive
const SHARED = "supportsAllDrives=true&includeItemsFromAllDrives=true";

// The folder of that name inside `parentId`, made if it isn't there yet.
export async function folder(name: string, parentId: string): Promise<{ id: string; url: string }> {
  const safe = name.replace(/['\\]/g, " ").trim();
  const query = `name='${safe}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const found = await driveFetch(`drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id)&${SHARED}`, { method: "GET" });
  const existing = found.files?.[0]?.id as string | undefined;
  const id =
    existing ??
    ((
      await driveFetch(`drive/v3/files?fields=id&${SHARED}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: safe, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
      })
    ).id as string);
  return { id, url: `https://drive.google.com/drive/folders/${id}` };
}

// A client's own folder under the parent, with the subfolder the files go in
// ("Brand assets"). Made once and remembered on the client row.
export async function clientFolder(clientName: string, subfolder: string) {
  const parent = await parentFolderId();
  const client = await folder(clientName, parent);
  const target = await folder(subfolder, client.id);
  return { client, target };
}


// A URL the browser can PUT a whole file to, without our access token and
// without the bytes ever passing through this app.
//
// This is how a client uploads something big. The alternative — the file
// arriving inside a server action, base64'd — is capped at about 4.5MB by
// the platform we deploy on, and a 400MB raw folder would be held in memory
// twice on the way through. Google's resumable session URL carries its own
// permission (that's why it must be treated as a secret and handed only to
// the person doing that upload), so the browser talks to Google directly and
// we only ever see the answers on the form.
// Google answers the browser's upload (CORS) only for the site named when
// the upload was started: pass the page's origin.
export async function resumableUploadUrl(
  file: { name: string; type: string; size: number },
  folderId: string,
  origin?: string
): Promise<string> {
  const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&${SHARED}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": file.type || "application/octet-stream",
      "X-Upload-Content-Length": String(file.size),
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify({ name: file.name, parents: [folderId] }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? `Drive said ${res.status}.`);
  }
  const url = res.headers.get("location");
  if (!url) throw new Error("Drive didn't return an upload address.");
  return url;
}

// The folders inside `parentId`, so an existing one can be recognised
// before a near-duplicate is created next to it (see lib/driveNames).
export async function subfolders(parentId: string): Promise<{ id: string; name: string }[]> {
  const query = `'${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const found = await driveFetch(
    `drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&pageSize=200&${SHARED}`,
    { method: "GET" }
  );
  return (found.files ?? []) as { id: string; name: string }[];
}

// The folder of that name under `parentId`, reusing one that's already
// there under a differently-punctuated name ("Dr. Tego" for Dr Tego)
// rather than creating a second one beside it.
// What's directly in a folder: files and folders, with when each went into Drive
// (a file's size in bytes; a video's length too, in seconds, where Drive knows it)
export async function children(folderId: string): Promise<{ id: string; name: string; folder: boolean; createdTime: string; size?: number; seconds?: number; width?: number; height?: number }[]> {
  const query = `'${folderId}' in parents and trashed=false`;
  const out: Awaited<ReturnType<typeof children>> = [];
  let page = "";
  do {
    const found = await driveFetch(`drive/v3/files?q=${encodeURIComponent(query)}&fields=nextPageToken,files(id,name,mimeType,createdTime,size,videoMediaMetadata(durationMillis,width,height))&pageSize=1000${page ? `&pageToken=${page}` : ""}&${SHARED}`, { method: "GET" });
    for (const f of (found.files ?? []) as { id: string; name: string; mimeType: string; createdTime: string; size?: string; videoMediaMetadata?: { durationMillis?: string; width?: number; height?: number } }[])
      out.push({ id: f.id, name: f.name, folder: f.mimeType === "application/vnd.google-apps.folder", createdTime: f.createdTime, ...(f.size ? { size: Number(f.size) } : {}), ...(f.videoMediaMetadata?.durationMillis ? { seconds: Number(f.videoMediaMetadata.durationMillis) / 1000 } : {}), ...(f.videoMediaMetadata?.width ? { width: f.videoMediaMetadata.width, height: f.videoMediaMetadata.height } : {}) });
    page = found.nextPageToken ?? "";
  } while (page);
  return out;
}

// A folder renamed, or moved from one folder to another
export async function updateFolder(id: string, change: { name?: string; move?: { from: string; to: string } }): Promise<void> {
  const move = change.move ? `&addParents=${change.move.to}&removeParents=${change.move.from}` : "";
  await driveFetch(`drive/v3/files/${id}?fields=id${move}&${SHARED}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change.name ? { name: change.name } : {}),
  });
}

// ---- Creative Exports by hand, for Nyra (Abhishek, 8 Dec 2026: "moving,
// file management, recovery ... anything we can do manually") ----
// Finding, restoring, moving and renaming; never deleting (drive-never-delete).
export type DriveItem = { id: string; name: string; folder: boolean; parents: string[]; trashed: boolean; size?: number; path: string };
const ITEM = "id,name,mimeType,parents,trashed,size";
type RawItem = { id: string; name: string; mimeType: string; parents?: string[]; trashed?: boolean; size?: string };
const asItem = (f: RawItem, path: string): DriveItem => ({ id: f.id, name: f.name, folder: f.mimeType === "application/vnd.google-apps.folder", parents: f.parents ?? [], trashed: !!f.trashed, ...(f.size ? { size: Number(f.size) } : {}), path });

// One file or folder by its id, with its path from Creative Exports; null
// when Drive won't show it or it's elsewhere in the Drive
export async function exportsItem(id: string): Promise<DriveItem | null> {
  const f = (await driveFetch(`drive/v3/files/${id}?fields=${ITEM}&${SHARED}`, { method: "GET" }).catch(() => null)) as RawItem | null;
  if (!f) return null;
  const base = (await driveSettings())[DRIVE_SETTINGS.exportsFolderName] ?? "Creative Exports";
  const where = await driveLocation(`https://drive.google.com/${f.mimeType === "application/vnd.google-apps.folder" ? "drive/folders" : "file/d"}/${f.id}`);
  const path = f.mimeType === "application/vnd.google-apps.folder" ? where : where && `${where} / ${f.name}`;
  return path?.startsWith(base) ? asItem(f, path) : null;
}

// By its name (or all of them), in Creative Exports, in the bin or out of
// it; each folder above is asked for once however many share it
export async function findInExports(name: string, { trashed = false, max = 15 } = {}): Promise<DriveItem[]> {
  const s = await driveSettings();
  const top = s[DRIVE_SETTINGS.exportsFolderId];
  const base = s[DRIVE_SETTINGS.exportsFolderName] ?? "Creative Exports";
  const q = `${name ? `name contains '${name.replace(/[\\']/g, (c) => `\\${c}`)}' and ` : ""}trashed=${trashed}`;
  const found = await driveFetch(`drive/v3/files?q=${encodeURIComponent(q)}&fields=files(${ITEM})&pageSize=${max}&${SHARED}`, { method: "GET" });
  const seen = new Map<string, Promise<RawItem | null>>();
  const get = (id: string) => {
    if (!seen.has(id)) seen.set(id, driveFetch(`drive/v3/files/${id}?fields=id,name,parents&${SHARED}`, { method: "GET" }).catch(() => null));
    return seen.get(id)!;
  };
  const pathOf = async (f: RawItem) => {
    const names = [f.name.trim()];
    let at = f.parents?.[0];
    for (let i = 0; at && i < 10; i++) {
      if (at === top) return [base, ...names].join(" / ");
      const up = await get(at);
      if (!up) return null;
      names.unshift(up.name.trim());
      at = up.parents?.[0];
    }
    return null;
  };
  const items = await Promise.all(((found.files ?? []) as RawItem[]).map(async (f) => ((p) => (p ? asItem(f, p) : null))(await pathOf(f))));
  return items.filter((x): x is DriveItem => !!x);
}

// By its path from Creative Exports ("Courageous Leaders / 2026 / Reels")
export async function exportsItemAt(path: string): Promise<DriveItem | null> {
  const s = await driveSettings();
  const base = s[DRIVE_SETTINGS.exportsFolderName] ?? "Creative Exports";
  const parts = path.split("/").map((x) => x.trim()).filter(Boolean);
  if (parts[0] && normalizeFolderName(parts[0]) === normalizeFolderName(base)) parts.shift();
  let at = { id: s[DRIVE_SETTINGS.exportsFolderId], name: base, folder: true, path: base, parents: [] as string[] };
  for (const part of parts) {
    const here = await children(at.id);
    const hit = here.find((c) => c.name.trim().toLowerCase() === part.toLowerCase()) ?? here.find((c) => normalizeFolderName(c.name) === normalizeFolderName(part));
    if (!hit) return null;
    at = { id: hit.id, name: hit.name, folder: hit.folder, path: `${at.path} / ${hit.name.trim()}`, parents: [at.id] };
    if (!hit.folder && part !== parts[parts.length - 1]) return null;
  }
  return { ...at, trashed: false };
}

// A delivery's file, put in Drive by hand, renamed as the app names a file
// it copies (lib/driveNames deliveryRenames; Abhishek, 10 Dec 2026). Only in
// Creative Exports. A thumbnail's whole Thumbnails folder, since every test
// one there is numbered; a link to any other folder is left alone. Never
// moves or bins anything.
export async function nameDelivered(link: string, piece: Parameters<typeof deliveryRenames>[0]): Promise<{ from: string; name: string }[]> {
  const id = /(drive|docs)\.google\.com/.test(link) ? link.match(/[-\w]{25,}/)?.[0] : undefined;
  const item = id ? await exportsItem(id) : null;
  if (!item || item.trashed) return [];
  const folderName = item.folder ? item.name : (item.path.split(" / ").at(-2) ?? "");
  const kindFolder = typeFolder(piece.type, [{ name: folderName }]);
  const wholeFolder = /thumbnail/i.test(piece.type) && !!kindFolder && "found" in kindFolder;
  if ((item.folder && !wholeFolder) || (!item.folder && !item.parents[0])) return [];
  const here = (await children(item.folder ? item.id : item.parents[0])).filter((f) => !f.folder);
  const own = wholeFolder ? here : here.filter((f) => f.id === item.id);
  const renames = deliveryRenames(piece, own, wholeFolder ? [] : here.filter((f) => f.id !== item.id).map((f) => f.name));
  for (const r of renames) await updateFolder(r.id, { name: r.name });
  return renames;
}

// Out of the bin, where it was
export async function restoreItem(id: string): Promise<void> {
  await driveFetch(`drive/v3/files/${id}?fields=id&${SHARED}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: false }) });
}

export async function folderLike(name: string, parentId: string): Promise<{ id: string; url: string }> {
  const existing = matchFolder(name, await subfolders(parentId));
  if (existing) return { id: existing.id, url: `https://drive.google.com/drive/folders/${existing.id}` };
  return folder(name, parentId);
}

// Where a finished file belongs: Creative Exports / <client> / <project>.
// Both levels are matched against what's there before anything is made —
// that folder has been organised by hand for years.
// Where a finished file goes (Abhishek, 26 Nov 2026): the client's folder
// in Creative Exports; in it, the project's folder, wherever the client keeps
// it (straight inside, or up to three levels in: "2026 / Liberty Mills",
// "2026 / 26th September - 5 October / Reel 115 - Skin Barrier");
// in that, the folder for its kind of work (Reels, Full Length, Trailer...).
// A project with no folder yet gets one in Client / Year / Batch (the batch
// only for a client that batches its work: its month, or its batch's name),
// holding only what's put in it: a reel makes Reels, a
// full length makes Full Length (Abhishek, 26 Nov 2026: many clients get no
// full length or copy). A folder counts for the project only if
// none of the client's other projects fits it better ("Room 101" is Room
// 101's, not Leadership Room 101's). preview: the path it would take, making
// nothing.
export async function exportFolder(
  clientName: string,
  projectName: string,
  {
    type = null,
    others = [],
    year = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" }).slice(0, 4),
    batch = null,
    preview = false,
  }: { type?: string | null; others?: string[]; year?: string; batch?: string | null; preview?: boolean } = {}
): Promise<{ id: string; url: string; path: string }> {
  const s = await driveSettings();
  const root = s[DRIVE_SETTINGS.exportsFolderId];
  if (!root) throw new Error("No Drive folder is set for finished work.");
  const base = s[DRIVE_SETTINGS.exportsFolderName] ?? "Creative Exports";
  const url = (id: string) => `https://drive.google.com/drive/folders/${id}`;
  const make = async (name: string, parentId: string) => (preview ? { id: "", url: "" } : folder(name, parentId));

  const clientMatch = matchFolder(clientName, await subfolders(root));
  const client = clientMatch ? { id: clientMatch.id, url: url(clientMatch.id), name: clientMatch.name } : { ...(await make(clientName, root)), name: clientName };

  // the project: in the client's folder, then one level in (years, months)
  let project: { id: string; url: string; path: string } | null = null;
  let fresh = false;
  if (client.id) {
    const fits = (f: { name: string }) => {
      const score = projectFolderScore(projectName, f.name);
      return score > 0 && !isTypeFolder(f.name) && !others.some((o) => projectFolderScore(o, f.name) > score) ? score : 0;
    };
    const top = await subfolders(client.id);
    const best = (list: { id: string; name: string; path: string }[]) =>
      list.map((f) => ({ f, score: fits(f) })).filter((x) => x.score).sort((a, b) => b.score - a.score)[0]?.f ?? null;
    // three levels in at most: client / year / batch or month / project
    // ("Dr Tego / 2026 / 26th September - 5 October / Reel 115 - Skin Barrier")
    let level = top.map((f) => ({ ...f, path: f.name.trim() }));
    let hit = best(level);
    for (let depth = 2; depth <= 3 && (!hit || fits(hit) < 3); depth++) {
      level = (await Promise.all(level.filter((g) => !isTypeFolder(g.name)).map(async (g) => (await subfolders(g.id)).map((f) => ({ ...f, path: `${g.path} / ${f.name.trim()}` }))))).flat();
      const deeper = best(level);
      if (deeper && (!hit || fits(deeper) > fits(hit))) hit = deeper;
    }
    if (hit) project = { id: hit.id, url: url(hit.id), path: hit.path.trim() };
  }
  if (!project) {
    // a new one goes in its year's folder, made if the client has none yet:
    // one layout for every client (Abhishek, 26 Nov 2026)
    const inYear = client.id ? matchFolder(year, await subfolders(client.id)) : null;
    const yearId = inYear?.id ?? (await make(year, client.id)).id;
    let parent = { id: yearId, path: (inYear?.name ?? year).trim() };
    // then its batch, for a client that batches its work (lib/invoiceBatches driveBatchOf)
    if (batch) {
      const inBatch = yearId ? matchFolder(batch, await subfolders(yearId)) : null;
      parent = { id: inBatch?.id ?? (await make(batch, yearId)).id, path: `${parent.path} / ${(inBatch?.name ?? batch).trim()}` };
    }
    const made = await make(projectName, parent.id);
    project = { ...made, path: `${parent.path} / ${projectName}` };
    fresh = true;
  }

  // its kind of work's folder in the project, made the first time it's
  // needed; an older project folder with no folders in it holds its files
  // itself (Dr Tego's, one per reel)
  // always its kind's folder, the same for every client (Abhishek, 26 Nov 2026)
  const existing = project.id && !fresh ? await subfolders(project.id) : [];
  const kind = typeFolder(type, existing);
  const here = { id: project.id, url: project.url, path: `${base} / ${client.name.trim()} / ${project.path}` };
  if (!kind) return here;
  if ("found" in kind) return { id: kind.found.id, url: url(kind.found.id), path: `${here.path} / ${kind.found.name.trim()}` };
  const made = project.id ? await make(kind.make, project.id) : { id: "", url: "" };
  return { ...made, path: `${here.path} / ${kind.make}` };
}

// Sends a file straight from wherever it is into Drive, without holding it
// in memory: the response body is piped into Drive's resumable upload as it
// arrives. A finished video is hundreds of megabytes, and buffering one
// would be the difference between working and falling over. sent: how many
// bytes have gone through so far, as they go. signal: stops it part way, and
// Drive keeps nothing of an upload that didn't finish.
export async function uploadFromUrl(
  source: string,
  file: { name: string; type: string; size: number },
  folderId: string,
  sent?: (bytes: number) => void,
  signal?: AbortSignal
): Promise<{ id: string; url: string }> {
  const session = await resumableUploadUrl(file, folderId);
  const download = await fetch(source, { signal });
  if (!download.ok || !download.body) throw new Error(`Couldn't fetch the file (${download.status}).`);
  let bytes = 0;
  const stream = sent
    ? download.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            sent((bytes += chunk.byteLength));
            out.enqueue(chunk);
          },
        }),
      )
    : download.body;

  const res = await fetch(session, {
    method: "PUT",
    headers: { "Content-Type": file.type || "application/octet-stream", "Content-Length": String(file.size) },
    body: stream,
    signal,
    // required by Node/undici when the body is a stream
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ?? `Drive refused the upload (${res.status}).`);
  return { id: body.id, url: body.webViewLink ?? `https://drive.google.com/file/d/${body.id}/view` };
}

// What a folder is called — used to confirm a pasted link really opens.
export async function driveFileName(id: string): Promise<string> {
  const file = await driveFetch(`drive/v3/files/${id}?fields=name,mimeType&${SHARED}`, { method: "GET" });
  if (file.mimeType !== "application/vnd.google-apps.folder") throw new Error("That link isn't a folder.");
  return file.name as string;
}

// Where a Drive link's file sits: its folders from Creative Exports (or the
// top of the Drive) down, "Creative Exports / Elle Sera / 2026 / November /
// Sarah Jayne Dunn / Reels". A folder link ends with that folder. A folder
// shared from someone else's Drive shows no parents and is where it starts.
// Null when it isn't a Drive link or Drive won't say (Abhishek, 27 Nov 2026).
export async function driveLocation(link: string): Promise<string | null> {
  const id = /(drive|docs)\.google\.com/.test(link) ? link.match(/[-\w]{25,}/)?.[0] : undefined;
  if (!id) return null;
  type Item = { id: string; name: string; mimeType: string; parents?: string[] };
  const get = (fid?: string): Promise<Item | null> =>
    fid ? driveFetch(`drive/v3/files/${fid}?fields=id,name,mimeType,parents&${SHARED}`, { method: "GET" }).catch(() => null) : Promise.resolve(null);
  // "root" is the account's own My Drive, which isn't a folder anyone files into
  const [top, root, item] = await Promise.all([driveSettings().then((s) => s[DRIVE_SETTINGS.exportsFolderId]), get("root"), get(id)]);
  if (!item) return null;
  const names: string[] = [];
  let at = item.mimeType === "application/vnd.google-apps.folder" ? item : await get(item.parents?.[0]);
  // ten folders up at most; a folder Drive won't show ends the path there
  for (let i = 0; at && at.id !== root?.id && i < 10; i++) {
    names.unshift(at.name);
    if (at.id === top || !at.parents?.length) break;
    at = await get(at.parents[0]);
  }
  return names.length ? names.join(" / ") : null;
}

// A file's bytes as Drive streams them (a tracked PDF to its viewer)
export async function downloadFile(id: string): Promise<Response> {
  return fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&${SHARED}`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
}

// Into Drive's trash, where it can be restored for 30 days
export async function trashFile(id: string): Promise<void> {
  await fetch(`https://www.googleapis.com/drive/v3/files/${id}?${SHARED}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ trashed: true }),
  });
}

export async function deleteFile(id: string): Promise<void> {
  await fetch(`https://www.googleapis.com/drive/v3/files/${id}?${SHARED}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });
}

// Finishes the connection: swaps the one-time code for the refresh token the
// uploads will use from then on.
// app: another Google app's (everyone's own calendar, lib/googleCalendar myCalendarApp)
export async function exchangeCode(code: string, origin: string, app?: { clientId: string; clientSecret: string }): Promise<{ refreshToken: string; email: string; scope: string }> {
  const settings = app ? null : await driveSettings();
  const clientId = app?.clientId ?? settings?.[DRIVE_SETTINGS.clientId];
  const clientSecret = app?.clientSecret ?? settings?.[DRIVE_SETTINGS.clientSecret];
  if (!clientId || !clientSecret) throw new Error("The Google app details are missing.");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: `${origin}/api/google/callback`,
      grant_type: "authorization_code",
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error_description ?? "Google wouldn't complete the connection.");
  if (!body.refresh_token) throw new Error("Google didn't return a lasting connection. Please try again.");

  const who = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${body.access_token}` },
  }).then((r) => r.json());
  // what was actually allowed: someone can untick a permission on Google's screen
  return { refreshToken: body.refresh_token, email: who?.email ?? "", scope: body.scope ?? "" };
}

// Confirms the folder client folders are made in is reachable, and
// remembers what it's called. This is the team's own folder — their Raw
// Files — so a client's files end up at Raw Files / <Client> / Brand assets,
// with nothing of ours in between.
export async function ensureAppFolder(): Promise<{ id: string; name: string }> {
  const settings = await driveSettings();
  const id = settings[DRIVE_SETTINGS.folderId];
  if (!id) throw new Error("No Drive folder has been chosen yet.");
  const name = await driveFileName(id);
  await saveDriveSettings({ [DRIVE_SETTINGS.folderName]: name });
  return { id, name };
}
