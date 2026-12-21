import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/auth";
import { decodePicture } from "@/lib/photos";

// A Leadwell lead's kept picture (an Instagram one, saved small with its
// channel read), as an image: the list links it with its version (?v=), so
// each browser fetches it once rather than every list load carrying it
// (Abhishek, 21 Dec 2026: Supabase's free 5 GB a month)
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getSessionUserId())) return new Response(null, { status: 401 });
  const { id } = await params;
  const [row] = await prisma.$queryRaw<{ pic: string | null }[]>`SELECT coalesce(channel->'avatars'->>'youtube', channel->'avatars'->>'instagram', channel->>'avatar') AS pic FROM "Lead" WHERE id = ${id}`;
  const picture = decodePicture(row?.pic);
  if (!picture) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(picture.bytes), {
    headers: {
      "Content-Type": picture.type,
      // private: it's behind sign-in, so no shared cache should keep it
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
