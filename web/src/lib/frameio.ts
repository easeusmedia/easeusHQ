import { prisma } from "./prisma";
import { otherFormat } from "./driveNames";

// Reading finished work out of Frame.io.
//
// Only ever reads. Nothing here writes to Frame.io — the editors' review
// threads are theirs, and this app's whole interest is "what is the finished
// file, and where can I fetch it once".
//
// Authentication is Adobe's, not Frame.io's own: V4 accounts refuse legacy
// developer tokens outright ("This account does not allow legacy developer
// tokens"), and Server-to-Server needs an account administered through the
// Adobe Admin Console, which this one isn't. What's left is OAuth as a
// person — the same shape as the Google Drive connection next door: consent
// once, keep the refresh token, trade it for an access token as needed.

export const FRAMEIO_SETTINGS = {
  clientId: "frameio.clientId",
  clientSecret: "frameio.clientSecret",
  refreshToken: "frameio.refreshToken",
  account: "frameio.account", // who consented, for the Integrations page
  accountId: "frameio.accountId", // the Frame.io account the shares live in
  accountName: "frameio.accountName", // its name, for the Integrations page
} as const;

const IMS = "https://ims-na1.adobelogin.com/ims";
const API = "https://api.frame.io/v4";

// offline_access is what makes the connection outlast the hour — without it
// Adobe returns no refresh token and this would need a human every time
export const SCOPES = "openid email profile offline_access additional_info.roles";

export async function frameioSettings(): Promise<Record<string, string>> {
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: "frameio." } } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function saveFrameioSettings(values: Record<string, string | null>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === null) await prisma.appSetting.deleteMany({ where: { key } });
    else await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
}

export async function frameioConnected(): Promise<boolean> {
  const s = await frameioSettings();
  return !!s[FRAMEIO_SETTINGS.refreshToken] && !!s[FRAMEIO_SETTINGS.accountId];
}

let cached: { token: string; expires: number } | null = null;
const EXPIRED = "The Frame.io connection has expired. Reconnect it under Integrations.";

// Whether Adobe still takes the saved connection: false only when it refuses
// it for good, not when it can't be reached
export async function frameioAlive(): Promise<boolean> {
  try {
    await accessToken();
    return true;
  } catch (e) {
    return (e as Error).message !== EXPIRED;
  }
}

async function accessToken(): Promise<string> {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const s = await frameioSettings();
  const [id, secret, refresh] = [
    s[FRAMEIO_SETTINGS.clientId],
    s[FRAMEIO_SETTINGS.clientSecret],
    s[FRAMEIO_SETTINGS.refreshToken],
  ];
  if (!id || !secret || !refresh) throw new Error("Frame.io isn't connected.");

  const res = await fetch(`${IMS}/token/v3`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: id, client_secret: secret, refresh_token: refresh }),
  });
  const body = await res.json().catch(() => null);
  // Adobe's refresh token runs out after 14 days unused, and the one saved on
  // 25 Sep did (21 Nov 2026: "access_denied", nothing found on delivery)
  if (!res.ok) {
    // refused for good: the dead token goes, so Integrations offers Connect
    // again rather than saying Connected (21 Nov 2026)
    if (body?.error === "access_denied" || body?.error === "invalid_grant") {
      await saveFrameioSettings({ [FRAMEIO_SETTINGS.refreshToken]: null });
      throw new Error(EXPIRED);
    }
    throw new Error(body?.error_description ?? "Adobe wouldn't refresh the Frame.io connection.");
  }
  // each refresh hands back a fresh one: kept, so a connection in use (the
  // nightly feedback read) never reaches its 14 days
  if (body.refresh_token && body.refresh_token !== refresh) await saveFrameioSettings({ [FRAMEIO_SETTINGS.refreshToken]: body.refresh_token });
  cached = { token: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

async function api(path: string) {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(
      (body as { errors?: { detail?: string }[] })?.errors?.[0]?.detail ?? `Frame.io said ${res.status}.`
    );
  }
  return body;
}

export async function exchangeCode(code: string, redirectUri: string): Promise<{ refreshToken: string; email: string }> {
  const s = await frameioSettings();
  const [id, secret] = [s[FRAMEIO_SETTINGS.clientId], s[FRAMEIO_SETTINGS.clientSecret]];
  if (!id || !secret) throw new Error("The Frame.io app details are missing.");

  const res = await fetch(`${IMS}/token/v3`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: id,
      client_secret: secret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error_description ?? "Adobe wouldn't complete the connection.");
  if (!body.refresh_token) throw new Error("Adobe didn't return a lasting connection. Please try again.");

  const me = await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${body.access_token}` } })
    .then((r) => r.json())
    .catch(() => null);
  return { refreshToken: body.refresh_token, email: me?.data?.email ?? "" };
}

// Which Frame.io account to ask about a share. There's usually more than one
// on a login (this team has three), and a share only resolves against the
// account that owns it, so the right one is found once and remembered.
export async function accounts(): Promise<{ id: string; name: string }[]> {
  const body = await api("/accounts");
  return ((body?.data ?? []) as { id: string; display_name?: string; name?: string }[]).map((a) => ({
    id: a.id,
    name: a.display_name ?? a.name ?? a.id,
  }));
}

// An f.io short link is what editors paste; it redirects to the real share.
export async function shareIdFrom(link: string): Promise<string | null> {
  try {
    const direct = link.match(/\/share\/([0-9a-f-]{36})/i)?.[1];
    if (direct) return direct;
    const res = await fetch(link, { redirect: "manual" });
    return (res.headers.get("location") ?? "").match(/\/share\/([0-9a-f-]{36})/i)?.[1] ?? null;
  } catch {
    return null;
  }
}

export type FrameioFile = {
  id: string;
  name: string;
  size: number | null;
  mediaType: string | null;
  // Frame.io only hands back a download address once it has finished
  // transcoding; anything else means "not yet"
  ready: boolean;
  createdAt: string | null;
  downloadUrl: string | null;
  // its real shape and length (in seconds), as Frame.io read them from the
  // file; null until it has
  width: number | null;
  height: number | null;
  seconds: number | null;
};

type RawFile = {
  id: string;
  name: string;
  type?: string;
  status?: string;
  file_size?: number;
  media_type?: string;
  created_at?: string;
  media_links?: { original?: { download_url?: string } };
  metadata?: { field_definition_name?: string; value?: unknown }[];
};

type RawAsset = RawFile & { head_version?: RawFile; parent_id?: string };

// A share's contents, from whichever Frame.io account owns it: the chosen
// one first, then any other this login can reach — the team's shares are
// spread across two of them, and which one a given review link belongs to
// isn't something anyone should have to know.
async function shareAssets(shareId: string, query = ""): Promise<{ accountId: string; assets: RawAsset[] }> {
  const s = await frameioSettings();
  const chosen = s[FRAMEIO_SETTINGS.accountId];
  if (!chosen) throw new Error("No Frame.io account has been chosen yet.");
  const others = (await accounts().catch(() => [])).map((a) => a.id).filter((id) => id !== chosen);
  let lastError: unknown = null;
  for (const accountId of [chosen, ...others]) {
    try {
      const body = await api(`/accounts/${accountId}/shares/${shareId}/assets${query}`);
      return { accountId, assets: (body?.data ?? []) as RawAsset[] };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("That share isn't in any Frame.io account we can see.");
}

export type FrameioComment = {
  id: string;
  text: string;
  createdAt: string;
  by: string | null;
  byEmail: string | null;
  // which cut of the video it was left on, 1 being the first
  version: number;
  // left on the video's newest cut
  latest: boolean;
  // when someone ticked it done in Frame.io (our editors tick what they've
  // fixed); null while it's open
  completedAt: string | null;
  // where it was left: the account and the cut's file, and the frame
  // (Frame.io counts a comment's timestamp in frames), for its snapshot
  accountId: string;
  fileId: string;
  frame: number | null;
};

// Every review comment on a share, across every cut of every video in it.
// Comments live on each version's file, not on the stack that holds them.
export async function shareComments(shareId: string): Promise<FrameioComment[]> {
  const { accountId, assets } = await shareAssets(shareId);
  // every video's cuts, then every cut's comments, each set asked for at once
  const stacks = await Promise.all(
    assets.map(async (a): Promise<RawFile[]> =>
      a.type === "version_stack" ? ((await api(`/accounts/${accountId}/version_stacks/${a.id}/children`))?.data ?? []) : [a]
    )
  );
  const cuts = stacks.flatMap((versions) =>
    [...versions]
      .sort((x, y) => (x.created_at ?? "").localeCompare(y.created_at ?? ""))
      .map((v, i) => ({ v, version: i + 1 }))
      .filter(({ v }) => (v.type ?? "file") === "file")
      .map((cut, i, all) => ({ ...cut, latest: i === all.length - 1 }))
  );
  const lists = await Promise.all(cuts.map(({ v }) => api(`/accounts/${accountId}/files/${v.id}/comments?include=owner`)));
  return lists.flatMap((body, i) =>
    ((body?.data ?? []) as { id: string; text?: string; created_at?: string; completed_at?: string | null; timestamp?: number | null; owner?: { name?: string; email?: string } }[])
      .filter((c) => c.text?.trim())
      .map((c) => ({
        id: c.id,
        text: c.text!.trim(),
        createdAt: c.created_at ?? new Date().toISOString(),
        by: c.owner?.name ?? null,
        byEmail: c.owner?.email ?? null,
        version: cuts[i].version,
        latest: cuts[i].latest,
        completedAt: c.completed_at ?? null,
        accountId,
        fileId: cuts[i].v.id,
        frame: typeof c.timestamp === "number" ? c.timestamp : null,
      }))
  );
}

// What's actually in a share, each with a download address for the original
// upload — the file as the editor exported it, not a proxy.
//
// Everything comes from this one listing because the per-file endpoint
// refuses these ids (a share's asset isn't reachable as a file in its own
// right). What a share holds is usually a *version stack* rather than a
// bare file — every cut of that video, newest first — so the one that
// matters is its head version.
//
// The addresses are short-lived signed URLs. They are fetched at the moment
// they're used and never stored, so a copy always re-lists the share.
//
// otherFormat: a trailer's other shape too, from the folder its share's video
// is in (lib/driveNames otherFormat), when the share doesn't have it.
export async function shareFiles(shareId: string, { otherFormat: withOther = false } = {}): Promise<FrameioFile[]> {
  const { accountId, assets } = await shareAssets(shareId, `?include=${INCLUDE}`);
  const files = assets
    .map((a) => (a.type === "version_stack" && a.head_version ? a.head_version : a))
    .filter((f) => (f.type ?? "file") === "file")
    .map(asFile);
  if (!withOther) return files;
  // ponytail: a folder's first 100 items; a busier folder needs its next pages
  const own = new Set(assets.map((a) => a.id));
  const beside = await Promise.all(
    [...new Set(assets.map((a) => a.parent_id).filter((p): p is string => !!p))].map(async (folder) => {
      const items = ((await api(`/accounts/${accountId}/folders/${folder}/children?include=${INCLUDE}&page_size=100`).catch(() => null))?.data ?? []) as RawAsset[];
      return Promise.all(
        items
          .filter((i) => !own.has(i.id))
          .map(async (i): Promise<RawFile | undefined> => {
            if (i.type !== "version_stack") return i;
            const cuts = ((await api(`/accounts/${accountId}/version_stacks/${i.id}/children?include=${INCLUDE}`).catch(() => null))?.data ?? []) as RawFile[];
            return [...cuts].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0];
          }),
      );
    }),
  );
  const other = otherFormat(files, beside.flat().filter((f): f is RawFile => (f?.type ?? "") === "file").map(asFile));
  return other ? [...files, other] : files;
}

const INCLUDE = "media_links.original,metadata";
function asFile(f: RawFile): FrameioFile {
  const measured = (field: string) => {
    const value = f.metadata?.find((m) => m.field_definition_name === field)?.value;
    return typeof value === "number" ? value : null;
  };
  return {
    id: f.id,
    name: f.name,
    size: f.file_size ?? null,
    mediaType: f.media_type ?? null,
    ready: (f.status ?? "") === "transcoded" && !!f.media_links?.original?.download_url,
    createdAt: f.created_at ?? null,
    downloadUrl: f.media_links?.original?.download_url ?? null,
    width: measured("Resolution - Width"),
    height: measured("Resolution - Height"),
    seconds: measured("Duration"),
  };
}

// A cut's smallest playable copy (Frame.io's 180p proxy), for taking a
// low-resolution snapshot of a frame. A short-lived signed address, fetched
// when it's used; null when Frame.io hasn't made one.
export async function smallVideoUrl(accountId: string, fileId: string): Promise<string | null> {
  const body = await api(`/accounts/${accountId}/files/${fileId}?include=media_links.video_h264_180`);
  const link = body?.data?.media_links?.video_h264_180;
  return link?.download_url ?? link?.url ?? null;
}
