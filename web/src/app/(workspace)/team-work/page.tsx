import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getViewer } from "@/lib/viewer";
import { getAllUsers, onStaff } from "@/lib/users";
import { isAbhishekOrAdmin } from "@/lib/actingUser";
import { seesTeamWork } from "@/lib/scope";
import { addDays, dayOf, shortDay, weekday } from "@/lib/editorKpi";
import { PrefetchLink } from "../PrefetchLink";
import { completedCount, completedPage, currentWork, currentWorkOf } from "./data";
import { PeopleWork, PersonWork } from "./PersonWork";

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// what the people list shows (?show=): what each person is on now, or what
// each finished yesterday or today, everyone at once (Ashmit, 2 Dec 2026:
// opening each person to see their yesterday was too many clicks)
const MODES = [
  { key: "now", label: "Working on now" },
  { key: "yesterday", label: "Finished yesterday" },
  { key: "today", label: "Finished today" },
] as const;
type Mode = (typeof MODES)[number]["key"];

export const dynamic = "force-dynamic";

// Everyone's work in one place (Abhishek, 26 Oct 2026; it was History): each
// person once, whatever departments they're in, with the tasks they're on
// now by name (Abhishek, 26 Oct 2026: a count said too little). Opening
// someone (?person=) shows what they're working on and everything they've
// finished. Level 1's and Admin & Technical's (scope seesTeamWork).
export default async function TeamWorkPage({ searchParams }: { searchParams: Promise<{ person?: string; show?: string }> }) {
  const { person: personId, show } = await searchParams;
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!seesTeamWork(viewer)) redirect("/home");

  const [users, titles] = await Promise.all([getAllUsers(), prisma.jobTitle.findMany({ select: { id: true, name: true } })]);
  // the title everyone sees, else their role's name, as People shows it
  const titleOf = (u: (typeof users)[number]) => u.position ?? titles.find((t) => t.id === u.jobTitleId)?.name ?? null;
  const today = dayOf(new Date());

  // someone who's left keeps their record, so a link to them still opens it
  const person = personId ? users.find((u) => u.id === personId) : undefined;
  if (person) {
    const [current, completed] = await Promise.all([currentWork(person), completedCount(person.id)]);
    return (
      <PersonWork
        key={person.id}
        person={{ id: person.id, name: person.name, title: titleOf(person) }}
        current={current}
        completed={completed}
        today={today}
        canDelete={isAbhishekOrAdmin(viewer)}
      />
    );
  }

  // what each person is on now, by the same rule as their own page (data.ts
  // currentWorkOf), or what they finished on the day; the people with work
  // on first, then by name
  const staff = users.filter(onStaff);
  const mode: Mode = show === "yesterday" || show === "today" ? show : "now";
  const day = mode === "yesterday" ? addDays(today, -1) : today;
  const work =
    mode === "now"
      ? await currentWorkOf(staff.map((u) => u.id))
      : new Map(await Promise.all(staff.map(async (u) => [u.id, (await completedPage(u.id, { from: day, to: day }, 0, 50)).cards] as const)));
  const people = staff
    .map((u) => ({ id: u.id, name: u.name, title: titleOf(u), now: work.get(u.id) ?? [] }))
    .sort((a, b) => Number(b.now.length > 0) - Number(a.now.length > 0) || a.name.localeCompare(b.name));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <h1 className="mr-auto text-2xl font-semibold tracking-tight">Team work</h1>
        <div className="flex flex-wrap items-center gap-3">
          {mode !== "now" && <p className="text-sm text-muted">{`${WEEKDAY[weekday(day)]}, ${shortDay(day)}`}</p>}
          <div role="tablist" aria-label="Show" className="flex rounded-full bg-white/[0.04] p-1 ring-1 ring-white/[0.07]">
            {MODES.map((m) => (
              <PrefetchLink
                key={m.key}
                href={m.key === "now" ? "/team-work" : `/team-work?show=${m.key}`}
                role="tab"
                aria-selected={mode === m.key}
                className={`whitespace-nowrap rounded-full px-3 py-1 text-sm transition-colors ${mode === m.key ? "bg-white/[0.1] text-foreground" : "text-muted hover:text-foreground"}`}
              >
                {m.label}
              </PrefetchLink>
            ))}
          </div>
        </div>
      </div>
      <PeopleWork key={mode} people={people} today={today} finishedOn={mode === "now" ? null : day} />
    </div>
  );
}
