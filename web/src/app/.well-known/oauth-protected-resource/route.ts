import { NextResponse } from "next/server";
import { mcpPathOf, originOf } from "@/lib/mcp/oauth";

// How to sign in to the Sales dashboard's MCP (RFC 9728): Easeus HQ signs
// people in itself. Also answered at …/oauth-protected-resource/api/mcp, and
// for each person's own address (…/api/mcp/u/<person>) as that address.
export function GET(request: Request) {
  const origin = originOf(request.headers);
  return NextResponse.json(
    { resource: `${origin}${mcpPathOf(new URL(request.url).pathname)}`, authorization_servers: [origin], bearer_methods_supported: ["header"], resource_name: "Easeus HQ" },
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
