import { prisma } from "@/lib/prisma";
import { pickByName } from "@/lib/assistant";
import { typeNamed } from "@/lib/deliverableTypes";
import { normalizeUrl } from "@/lib/links";
import { children, exportFolder, exportsItem, exportsItemAt, findInExports, folder, restoreItem, updateFolder, type DriveItem } from "@/lib/drive";
import { shareFiles, shareIdFrom } from "@/lib/frameio";
import { withUndo, type Ref } from "@/lib/undo";
import type { Proposal } from "./proposals";
import { findTask } from "./tools";
import { approveFile, copyFrameioFileToDrive, moveTask } from "../actions";
import { addProjectAsset, updateProjectAsset } from "../clients/actions";

// Files through Nyra (Abhishek, 8 Dec 2026: "moving, file management,
// recovery, switching, anything we can do manually on the dashboard"): a
// project's files (their links, approving, switching two, adding one), a
// task's Frame.io video copied to Drive and delivered, and Creative Exports
// itself (restoring from the bin, moving, renaming, a new folder). The same
// contract as edits.ts: looked up and checked, shown before → after, done
// only on Confirm, through the app's own actions where there is one.
// Nothing in Drive is ever deleted or put in the bin (drive-never-delete).

type Changes = Record<string, unknown>;
export const FILE_OPS = "link, approve, swap, add, copy, restore, drive_move, drive_rename, folder";
const text = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim().replace(/\s+/g, " "));
const failed = (res: { error?: string }) => res.error ?? null;
const mb = (n?: number) => (n ? ` · ${Math.round(n / 1048576)}MB` : "");

// a file is told apart by its project: the one given, else the one the
// admin's own words name ("... in Hannah Ayala" is "23. Hannah Ayala")
const pickFor = (said: string): typeof pickByName => (rows, q, what, hint) => {
  const hit = pickByName(rows, q, what, hint);
  if (typeof hit !== "string") return hit;
  const words = said.toLowerCase();
  const alike = rows.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
  const named = alike.filter((r) => {
    const project = (r.where ?? "").split(" · ").pop()!.toLowerCase().replace(/^\d+\.\s*/, "").trim();
    return project.length > 2 && words.includes(project);
  });
  return named.length === 1 ? named[0] : hit.replace("Ask the admin which, then pass it as board or client.", "Pass its project as project, from the admin's words; ask only if they didn't say.");
};

const projectFiles = async () =>
  (await prisma.projectAsset.findMany({ select: { id: true, name: true, link: true, project: { select: { name: true, type: true, client: { select: { name: true } } } } } })).map((a) => ({
    id: a.id,
    name: a.name,
    link: a.link,
    where: `${a.project.client.name} · ${a.project.name || a.project.type}`,
  }));
const projects = async () =>
  (await prisma.project.findMany({ select: { id: true, name: true, type: true, client: { select: { name: true } } } })).map((p) => ({ id: p.id, name: p.name || p.type, where: p.client.name }));

// A file or folder in Creative Exports: by its link, its path from there
// ("Courageous Leaders / 2026 / Matt Porter / Reels") or its name
async function driveTarget(ref: string, inBin = false): Promise<DriveItem | string> {
  const id = /(drive|docs)\.google\.com/.test(ref) ? ref.match(/[-\w]{25,}/)?.[0] : undefined;
  if (id) return (await exportsItem(id)) ?? "That link isn't in Creative Exports, or Drive won't show it.";
  const parts = ref.split("/").map((x) => x.trim()).filter(Boolean);
  // in the bin, a path is its name and where it was
  if (parts.length > 1 && !inBin) return (await exportsItemAt(ref)) ?? `Nothing at ${ref} in Creative Exports.`;
  const name = parts[parts.length - 1] ?? "";
  if (!name) return "Say which file or folder: its path, link or name.";
  // the bin by the words of where it was ("Thumbnail 1 Matt Porter"); the rest by name
  const hits = inBin ? await binItems(ref) : await findInExports(name);
  const exact = hits.filter((h) => h.name.toLowerCase() === name.toLowerCase());
  if (exact.length === 1 || hits.length === 1) return exact[0] ?? hits[0];
  const viaItsProject = !hits.length && !inBin ? await byProject(ref) : null;
  if (viaItsProject) return viaItsProject;
  if (!hits.length) return inBin ? `Nothing called "${name}" from Creative Exports is in the bin.` : `Nothing called "${name}" in Creative Exports. Give its path or link.`;
  return `Which one? ${hits.slice(0, 8).map((h) => h.path).join("; ")}. Give its path.`;
}

// Named the way people say it: "Matt Porter Reel 3" (a project's file, by
// the Drive link it has), "Matt Porter Trailer" or "the Trailer folder of
// Matt Porter" (its folder for that kind of work), "Matt Porter" (its folder)
async function byProject(ref: string): Promise<DriveItem | null> {
  const q = ref.toLowerCase();
  const all = await prisma.project.findMany({ select: { id: true, name: true, type: true, client: { select: { name: true, projects: { select: { name: true, type: true } } } } } });
  const p = all.filter((x) => x.name && q.includes(x.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
  if (!p) return null;
  const rest = q.replace(p.name.toLowerCase(), " ").replace(/\b(the|of|in|for|from|file|files|folder|drive|video)\b|[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (rest.length) {
    const files = await prisma.projectAsset.findMany({ where: { projectId: p.id, link: { contains: "google.com" } }, select: { name: true, link: true } });
    const file = files.find((f) => rest.every((w) => f.name.toLowerCase().includes(w)));
    const id = file?.link?.match(/[-\w]{25,}/)?.[0];
    const item = id ? await exportsItem(id) : null;
    if (item) return item;
  }
  const others = p.client.projects.map((x) => x.name || x.type).filter((n) => n !== p.name);
  const f = await exportFolder(p.client.name, p.name, { type: rest.join(" ") || null, others, preview: true });
  return f.id ? exportsItem(f.id) : null;
}

// what's in a folder (or what's in the bin), for the records tool
export async function driveRows(q = ""): Promise<string[]> {
  const at = q ? await driveTarget(q) : await exportsItemAt("");
  if (!at || typeof at === "string") return [at ?? "Creative Exports isn't set up."];
  if (!at.folder) return [`${at.path}${mb(at.size)}`];
  const rows = (await children(at.id)).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
  return [`In ${at.path}:`, ...rows.map((c) => `${c.folder ? "folder " : ""}${c.name}${mb(c.size)} · added ${c.createdTime.slice(0, 10)}`)];
}
const FILLER = /\b(the|of|in|for|from|bin|trash|file|files|folder|drive|restore|recover)\b/g;
async function binItems(q: string) {
  const words = q.toLowerCase().replace(FILLER, " ").split(/[\s/]+/).filter(Boolean);
  return (await findInExports("", { trashed: true, max: 200 })).filter((h) => words.every((w) => h.path.toLowerCase().includes(w)));
}
export async function binRows(q = ""): Promise<string[]> {
  return (await binItems(q)).slice(0, 30).map((h) => `${h.path}${mb(h.size)}`);
}

export async function prepareFile(ref: string, c: Changes, question = ""): Promise<Proposal | string> {
  const pick = pickFor(question);
  const op = text(c.do).toLowerCase();
  const hint = text(c.project ?? c.client ?? c.board);
  const out = (targetId: string, title: string, lines: Proposal["lines"], values: Proposal["values"] = {}): Proposal => ({ action: "file", target: "other", targetId, title, lines, values: { do: op, ...values } });
  const linkOf = (raw: string) => (raw ? normalizeUrl(raw) : null);

  try {
    switch (op) {
      case "link": {
        const f = pick(await projectFiles(), ref, "file", hint);
        if (typeof f === "string") return f;
        const raw = text(c.link);
        const link = linkOf(raw);
        if (raw && !link) return "That doesn't look like a link.";
        if ((f.link ?? "") === (link ?? "")) return "It already has that link.";
        return out(f.id, `${f.where} · ${f.name}`, [{ field: "Link", from: f.link ?? "none", to: link ?? "none" }], { link: link ?? "" });
      }
      case "approve": {
        const f = pick(await projectFiles(), ref, "file", hint);
        if (typeof f === "string") return f;
        const raw = text(c.link);
        const link = linkOf(raw);
        if (raw && !link) return "That doesn't look like a link.";
        const grade = text(c.grade);
        return out(f.id, `${f.where} · ${f.name}`, [{ field: "Approve", from: "", to: `delivered with ${link ?? f.link ?? "its task's link"}${grade ? `, graded ${grade}` : ""}` }], { link: link ?? "", grade });
      }
      case "swap": {
        const files = await projectFiles();
        // two files named alike in several projects: the pair in one project
        const named = (q: string) => files.filter((f) => f.name.toLowerCase() === q.toLowerCase());
        const pair = hint ? [] : named(ref).flatMap((x) => named(text(c.with)).filter((y) => y.where === x.where).map((y) => [x, y]));
        const a = pair.length === 1 ? pair[0][0] : pick(files, ref, "file", hint);
        if (typeof a === "string") return a;
        const b = pair.length === 1 ? pair[0][1] : pick(files, text(c.with), "file", hint || a.where);
        if (typeof b === "string") return b;
        if (a.id === b.id) return "Those are the same file.";
        return out(a.id, `${a.where} · ${a.name} and ${b.name}`, [
          { field: `${a.name} link`, from: a.link ?? "none", to: b.link ?? "none" },
          { field: `${b.name} link`, from: b.link ?? "none", to: a.link ?? "none" },
        ], { with: b.id });
      }
      case "add": {
        const p = pick(await projects(), text(c.project) || hint, "project", text(c.client));
        if (typeof p === "string") return p;
        const name = text(c.name) || ref;
        const raw = text(c.link);
        if (raw && !linkOf(raw)) return "That doesn't look like a link.";
        const type = text(c.type) || typeNamed(name);
        return out(p.id, `${p.where} · ${p.name}`, [{ field: "New file", from: "", to: `${name} (${type})${raw ? `, ${linkOf(raw)}` : ""}` }], { name, type, link: linkOf(raw) ?? "" });
      }
      case "copy": {
        const found = await findTask(ref);
        if ("error" in found) return found.error;
        if (found.kind !== "task") return "Only a client task has a Frame.io video.";
        const t = await prisma.task.findUniqueOrThrow({ where: { id: found.t.id }, select: { id: true, title: true, frameioLink: true } });
        if (!t.frameioLink) return "That task has no Frame.io link.";
        const share = await shareIdFrom(t.frameioLink);
        const vids = share ? await shareFiles(share) : [];
        const want = text(c.file).toLowerCase();
        const pickVid = want ? vids.filter((v) => v.name.toLowerCase().includes(want)) : vids;
        if (pickVid.length !== 1) return pickVid.length ? `Which video? ${pickVid.map((v) => v.name).join("; ")}` : "Its Frame.io link has no video like that.";
        const v = pickVid[0];
        if (!v.ready) return "Frame.io is still processing that video.";
        const grade = text(c.grade);
        return out(t.id, t.title, [{ field: "Copy to Drive and deliver", from: "", to: `${v.name}${mb(v.size ?? undefined)}${grade ? `, graded ${grade}` : ""}` }], { file: v.id, grade });
      }
      case "restore": {
        const it = await driveTarget(ref, true);
        if (typeof it === "string") return it;
        return out(it.id, it.name, [{ field: "Restore from the bin", from: "", to: `${it.path}${mb(it.size)}` }]);
      }
      case "drive_move": {
        const it = await driveTarget(ref);
        if (typeof it === "string") return it;
        const to = await driveTarget(text(c.to));
        if (typeof to === "string") return to;
        if (!to.folder) return "Move it into a folder.";
        if (it.parents.includes(to.id)) return "It's already there.";
        if (to.path.startsWith(`${it.path} /`)) return "A folder can't go inside itself.";
        return out(it.id, it.name, [{ field: "Move", from: it.path, to: `${to.path} / ${it.name}` }], { from: it.parents[0] ?? "", to: to.id });
      }
      case "drive_rename": {
        const it = await driveTarget(ref);
        if (typeof it === "string") return it;
        const name = text(c.name);
        if (!name || /[\\/]/.test(name)) return "Give it a new name (no slashes).";
        if (name === it.name) return "It already has that name.";
        return out(it.id, it.path, [{ field: "Name", from: it.name, to: name }], { name });
      }
      case "folder": {
        const into = await driveTarget(text(c.in));
        if (typeof into === "string") return into;
        if (!into.folder) return "Say which folder to make it in.";
        const name = text(c.name) || ref;
        if (!name || /[\\/]/.test(name)) return "Give the folder a name (no slashes).";
        return out(into.id, into.path, [{ field: "New folder", from: "", to: `${into.path} / ${name}` }], { name });
      }
    }
  } catch (err) {
    return err instanceof Error ? err.message : "Drive or Frame.io didn't answer.";
  }
  return `Say what to do with the file (do): ${FILE_OPS}.`;
}

// Confirmed: checked once more, then done
export async function applyFile(p: Proposal): Promise<string | null> {
  const v = p.values;
  const id = p.targetId;
  try {
    switch (v.do) {
      case "link": {
        const f = await prisma.projectAsset.findUnique({ where: { id }, select: { name: true, contentType: true } });
        if (!f) return "That file no longer exists.";
        return failed(await updateProjectAsset(id, { name: f.name, contentType: f.contentType, link: String(v.link ?? "") }));
      }
      case "approve":
        return failed(await approveFile(id, { driveLink: String(v.link ?? ""), ...(v.grade ? { grade: String(v.grade) } : {}) }));
      case "swap": {
        const rows = await prisma.projectAsset.findMany({ where: { id: { in: [id, String(v.with)] } }, select: { id: true, link: true, task: { select: { id: true, driveLink: true } } } });
        const a = rows.find((r) => r.id === id);
        const b = rows.find((r) => r.id === String(v.with));
        if (!a || !b) return "One of those files no longer exists.";
        const refs: Ref[] = [{ table: "ProjectAsset", id: a.id }, { table: "ProjectAsset", id: b.id }, ...[a.task, b.task].flatMap((t) => (t ? [{ kind: "task" as const, id: t.id }] : []))];
        await withUndo(refs, async () => {
          await prisma.projectAsset.update({ where: { id: a.id }, data: { link: b.link } });
          await prisma.projectAsset.update({ where: { id: b.id }, data: { link: a.link } });
          // a task carrying its file's link takes the other one with it
          if (a.task && a.task.driveLink === a.link) await prisma.task.update({ where: { id: a.task.id }, data: { driveLink: b.link } });
          if (b.task && b.task.driveLink === b.link) await prisma.task.update({ where: { id: b.task.id }, data: { driveLink: a.link } });
        }, { label: "Switched two files' links" });
        return null;
      }
      case "add":
        return failed(await addProjectAsset(id, { name: String(v.name), contentType: String(v.type), link: String(v.link ?? "") }));
      case "copy": {
        const res = await copyFrameioFileToDrive({ task: id }, String(v.file));
        if (res.error || !res.url) return res.error ?? "No Drive link came back.";
        return failed(await moveTask(id, "delivered_and_uploaded", { driveLink: res.url, ...(v.grade ? { grade: String(v.grade) } : {}) }));
      }
      case "restore": {
        const it = await exportsItem(id);
        if (!it?.trashed) return "It isn't in the bin any more.";
        await restoreItem(id);
        return null;
      }
      case "drive_move": {
        const it = await exportsItem(id);
        if (!it) return "That's no longer in Creative Exports.";
        if (!it.parents.includes(String(v.from))) return "It has moved since. Ask again.";
        await updateFolder(id, { move: { from: String(v.from), to: String(v.to) } });
        return null;
      }
      case "drive_rename":
        if (!(await exportsItem(id))) return "That's no longer in Creative Exports.";
        await updateFolder(id, { name: String(v.name) });
        return null;
      case "folder":
        await folder(String(v.name), id);
        return null;
    }
  } catch (err) {
    return err instanceof Error ? err.message : "Drive or Frame.io didn't answer.";
  }
  return "That isn't something I can do with files.";
}
