import { prisma } from "./prisma";
import { PUBLIC_CLIENT_SELECT } from "./publicUser";

// Every current client's projects, as a task form's project list shows them
// (Home, My tasks, Production). Kept by this server and read again only when
// a project or a client changed (their rows' versions, xmin): the whole list
// went out of the database on every one of those pages (Abhishek, 21 Dec
// 2026: Supabase's free 5 GB a month).
const read = (): Promise<CurrentProject[]> =>
  prisma.project.findMany({
    where: { client: { status: "current" } },
    // only what a task form's project list shows
    select: { id: true, name: true, type: true, client: { select: PUBLIC_CLIENT_SELECT } },
    // newest first within each client: a task form lists a client's
    // latest few projects and searches for the rest
    orderBy: [{ client: { name: "asc" } }, { createdAt: "desc" }],
  });
type CurrentProject = { id: string; name: string; type: string; client: { id: string; name: string; slug: string } };
let kept: { v: string; rows: CurrentProject[] } | null = null;

export async function currentProjects(): Promise<CurrentProject[]> {
  const [mark] = await prisma.$queryRaw<{ v: string | null }[]>`
    select md5(coalesce((select string_agg(id || xmin::text, ',' order by id) from "Project"), '') || '|' || coalesce((select string_agg(id || xmin::text, ',' order by id) from "Client"), '')) as v`;
  if (kept?.v === mark?.v) return kept.rows;
  const rows = await read();
  kept = { v: mark?.v ?? "", rows };
  return rows;
}
