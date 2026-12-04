import type { FrameioComment } from "./frameio";

// The rules for the client's changes (lib/clientChangesCheck does the
// reading and makes the revision).

// What the client may still want changed: comments on the newest cut, left
// since it first reached them, that nobody has ticked done in Frame.io. Not
// since its last move: moving it back and forth by hand mustn't hide them.
export function openChanges<C extends Pick<FrameioComment, "createdAt" | "latest" | "completedAt">>(comments: C[], withClientSince: Date): C[] {
  return comments.filter((c) => c.latest && !c.completedAt && new Date(c.createdAt) >= withClientSince);
}
// those not read yet
export const unread = <C extends Pick<FrameioComment, "id">>(comments: C[], seen: string[]): C[] => comments.filter((c) => !seen.includes(c.id));

// what its person sees on the task (its review notes): the comments, as written
export const changeNotes = (comments: { text: string; byClient: boolean; by: string | null }[]) =>
  comments.map((c) => `${c.byClient ? "Client" : (c.by ?? "Our team")}: ${c.text}`).join("\n");

export type Read = { changes: boolean; understood: boolean };
// back to Revision requested: a change asked for, or Claude couldn't tell
export const movesBack = (r: Read) => r.changes || !r.understood;

// A revision's name: "Matt Porter Trailer Revised", then "… Revised 2"
export function revisedTitle(title: string): string {
  const m = /^(.*) Revised(?: (\d+))?$/.exec(title);
  return m ? `${m[1]} Revised ${Number(m[2] ?? 1) + 1}` : `${title} Revised`;
}
