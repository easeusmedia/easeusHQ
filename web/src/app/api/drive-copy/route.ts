import { copyFrameioFileToDrive, type FileRef } from "@/app/(workspace)/actions";
import { originOf } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
// a finished video is hundreds of megabytes (Vercel Pro's longest)
export const maxDuration = 800;

// A file copied from Frame.io to Drive for its delivery, telling the page
// how far it is as it goes (Abhishek, 7 Dec 2026: a bar with its percentage),
// one line of JSON at a time: { n, of } in bytes, then the copy's own answer
// ({ url, path } or { error }). The page cancelling it, or going, stops the
// copy (vercel.json lets this one know: supportsCancellation).
export async function POST(request: Request) {
  // only from the app's own pages: the sign-in cookie alone would let another site start one
  if (request.headers.get("origin") !== originOf(request.headers)) return new Response("Not allowed.", { status: 403 });
  const body = (await request.json().catch(() => null)) as { ref?: FileRef; fileId?: unknown } | null;
  const ref = body?.ref;
  const valid = ref && typeof ref === "object" && (typeof (ref as { task?: unknown }).task === "string" || typeof (ref as { file?: unknown }).file === "string");
  if (!valid || typeof body?.fileId !== "string") return Response.json({ error: "That isn't a file to copy." }, { status: 400 });

  const encoder = new TextEncoder();
  const stop = new AbortController();
  request.signal.addEventListener("abort", () => stop.abort());
  const stream = new ReadableStream<Uint8Array>({
    cancel: () => stop.abort(),
    async start(out) {
      const send = (line: object) => {
        try {
          out.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        } catch {}
      };
      // four times a second at most, and the end
      let last = 0;
      const answer = await copyFrameioFileToDrive(ref, body.fileId as string, (n, of) => {
        const now = Date.now();
        if (now - last < 250 && n < of) return;
        last = now;
        send({ n, of });
      }, stop.signal).catch(() => ({ error: "The copy didn't finish. Try again." }));
      send(answer);
      try {
        out.close();
      } catch {}
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
