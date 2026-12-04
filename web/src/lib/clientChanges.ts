import type { FrameioComment } from "./frameio";

// The rules for the client's changes from Frame.io (lib/clientChangesCheck
// does the reading and the moving).

// the comments left since it was last sent to the client that haven't been read yet
export function unread<C extends Pick<FrameioComment, "id" | "createdAt">>(comments: C[], sentAt: Date, seen: string[]): C[] {
  return comments.filter((c) => new Date(c.createdAt) >= sentAt && !seen.includes(c.id));
}

// what its person sees on the task (its review notes): the comments, as written
export const changeNotes = (comments: { text: string; byClient: boolean; by: string | null }[]) =>
  comments.map((c) => `${c.byClient ? "Client" : (c.by ?? "Our team")}: ${c.text}`).join("\n");

export type Read = { changes: boolean; understood: boolean };
// back to Revision requested: a change asked for, or Claude couldn't tell
export const movesBack = (r: Read) => r.changes || !r.understood;
