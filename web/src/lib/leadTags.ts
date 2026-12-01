import type { Prisma } from "@prisma/client";
import { sameName, TAB_TAG_COLOR, TAGS, tabTag } from "./leadSheet.ts";

// A Leadwell tab's tag of this name on its Tags property, made the first
// time it's needed. null: the tab has no Tags.
export async function tagNamed(tx: Prisma.TransactionClient, boardId: string, name: string) {
  const field = await tx.boardField.findFirst({
    where: { boardId, kind: "multi", name: { equals: TAGS, mode: "insensitive" } },
    select: { id: true, options: { select: { id: true, name: true, sortOrder: true } } },
  });
  if (!field) return null;
  const option =
    field.options.find((o) => sameName(o.name, name)) ??
    (await tx.fieldOption.create({ data: { fieldId: field.id, name, color: TAB_TAG_COLOR[name] ?? "blue", sortOrder: Math.max(0, ...field.options.map((o) => o.sortOrder)) + 1 }, select: { id: true } }));
  return { field, id: option.id };
}

// A lead put on a Leads tab that has a tag of its own (lib/leadSheet tabTag:
// POD-CORE's leads are Core, POD-AMP's Amplifier) takes it, however it got
// there: added in the app, by Claude (add_leads) or moved from another tab.
export async function withTabTag(tx: Prisma.TransactionClient, board: { id: string; name: string }, values: Record<string, unknown>): Promise<Record<string, unknown>> {
  const name = tabTag(board.name);
  const tag = name ? await tagNamed(tx, board.id, name) : null;
  if (!tag) return values;
  const had = Array.isArray(values[tag.field.id]) ? (values[tag.field.id] as string[]) : [];
  return had.includes(tag.id) ? values : { ...values, [tag.field.id]: [...had, tag.id] };
}
