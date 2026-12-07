import { NextResponse } from "next/server";
import { handleRpc } from "./protocol";
import { INFO, salesTools } from "./tools";
import { touchKey, viewerForKey } from "./keys";
import { MCP_PATH, originOf } from "./oauth";
import { runAs } from "@/lib/viewer";
import { isFounder } from "@/lib/scope";

type KeyViewer = NonNullable<Awaited<ReturnType<typeof viewerForKey>>>;

// One MCP message (Streamable HTTP, stateless: one POST, one answer), run as
// the key's owner (runAs) through the same actions the app uses. Shared by
// /api/mcp and /api/mcp/u/<person> (signed in through OAuth) and /api/mcp/<key>
// (a key in the address).
export async function answerMcp(request: Request, viewer: KeyViewer): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > 4_000_000) return NextResponse.json({ error: "That's too much at once. Send fewer leads a call." }, { status: 413 });
  const body = await request.json().catch(() => null);
  if (body == null) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });

  const { connectionId, lastUsedAt, ...acting } = viewer;
  const origin = originOf(request.headers);
  // whose this is, on every tool too, as not every Claude reads the instructions:
  // people sharing a Claude account each have their own connected. A shared
  // account reaches the connector whoever is at the computer, and nothing
  // here can tell who that is (Abhishek, 7 Dec 2026: Pankaj's leads went in
  // as Vivek's, with only Vivek's connected), so below Level 1 Claude makes
  // sure first.
  const name = acting.name.replace(/ via Claude$/, "");
  const whose = isFounder(acting)
    ? `${name}'s Easeus HQ. If someone else's is connected too, use the one that belongs to whoever is asking. If you don't know who that is, ask before using either.`
    : `${name}'s Easeus HQ: everything done here is done as ${name}. Before the first change in a chat, make sure you're working for ${name}; if the chat hasn't made that clear, ask. If someone else's is connected too, use the one that belongs to whoever is asking. For anyone else with none of their own, don't use this: they add their own in Claude (Settings › Connectors › Add custom connector) at ${origin}${MCP_PATH}/u/<their Easeus HQ email before the @> (their Account window in Easeus HQ shows it) and sign in with their own Easeus HQ email and password.`;
  const tools = salesTools(acting, origin).map((t) => ({ ...t, description: `${whose} ${t.description}` }));
  const info = { ...INFO, instructions: `${whose}\n${INFO.instructions}`, icons: [{ src: `${origin}/app-icon-512.png`, mimeType: "image/png", sizes: ["512x512"] }], websiteUrl: origin };
  const answer = await runAs(acting, () => handleRpc(body, tools, info));
  await touchKey(connectionId, lastUsedAt);

  if (answer === null) return new Response(null, { status: 202 });
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("application/json") || !accept.includes("text/event-stream")) return NextResponse.json(answer);
  // a client that only takes a stream gets the one answer as one event
  return new Response(`event: message\ndata: ${JSON.stringify(answer)}\n\n`, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

// no server-sent stream to open, no session to end
export const POST_ONLY = () => new Response("This connection takes POST only.", { status: 405, headers: { allow: "POST" } });
