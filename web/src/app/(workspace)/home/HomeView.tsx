"use client";

import { Fragment, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PrefetchLink as Link } from "@/app/(workspace)/PrefetchLink";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSignature,
  Forward,
  GripVertical,
  Layers,
  ListChecks,
  Maximize2,
  MessageSquare,
  Plus,
  Receipt,
  StickyNote,
  UserPlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { Avatar, type TaskCardData } from "../TaskCard";
import { ADD_BUTTON, PlusBadge } from "../AddButton";
import { Dropdown } from "../Dropdown";
import { DatePicker } from "../DatePicker";
import { closeOnBackdrop } from "../dialog";
import { tickTask, type TaskFormState } from "../actions";
import { moveWorkTask } from "../my-tasks/actions";
import { Composer, type TodoKind } from "../my-tasks/TodoList";
import { WorkTaskDialog, type Project } from "../my-tasks/WorkTaskDialog";
import type { WorkTaskCardData } from "../my-tasks/WorkTaskCard";
import { TaskDetailsDialog } from "../TaskDetailsDialog";
import type { TaskTagOption } from "../TaskTagPicker";
import { addDays, daysBetween, shortDay, weekday } from "@/lib/editorKpi";
import { calendarConsentUrl, myCalendarConsentUrl } from "@/lib/driveClient";
import type { Role } from "@/lib/workflow";
import type { Meeting } from "@/lib/googleCalendar";
import { addNotice, clearNotice, disconnectMyCalendar, shareMyCalendar, forwardNotice, hideNotice, noticeDone, noticeLater, noticesSeen, noticeToTask, scheduleMeeting } from "./actions";
import { warmTask } from "../taskWarm";
import { useDriveLinkPrompt } from "../DriveLinkPrompt";
import { useFrozen } from "../FrozenTasks";
import { MENU_ITEM, MoreMenu } from "../MoreMenu";
import type { HomeClient, HomeNumberGroup } from "./numbers";

export type HomeItem = {
  key: string;
  id: string;
  source: "task" | "work";
  workflow: string;
  title: string;
  status: string;
  meaning: string;
  pill: string;
  due: string | null;
  delivery: string | null;
  client: string | null;
  department: string | null;
  person: { id: string; name: string } | null;
  strikes: number;
  // the task itself, for its window
  task?: TaskCardData;
  todo?: WorkTaskCardData;
};

export type Notice = {
  key: string;
  id?: string;
  kind: "invoice" | "contract" | "message" | "note" | "overdue" | "shared";
  tone: "rose" | "amber" | "accent" | "neutral";
  text: string;
  sub?: string;
  href?: string;
  // the task it's about (an item's key), to open it
  open?: string;
  // not seen before this visit
  fresh?: boolean;
  // Level 1 and 2: their own remark on it; and, passed on to them, who did
  // and the remark it came with
  remark?: string | null;
  forwardedBy?: string | null;
  forwardRemark?: string | null;
  // made into a task (lib/noticeState): the client it's about, the task's
  // name to start from, what Done says ("Mark invoiced"), and the task once
  // made: who has it, when it's due, whether that's passed
  clientId?: string;
  taskTitle?: string;
  doneLabel?: string;
  task?: { who: string; due: string | null; late: boolean };
};

type Env = { editors: { id: string; name: string }[]; projects: Project[]; taskTags: TaskTagOption[]; actingRole: Role; actingUserId: string };

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ADMIN_TASKS = "Admin tasks";

// "11:30 am", in IST
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const istDay = (iso: string) => new Date(new Date(iso).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

// ---------- the layout: sections in two columns, each collapsible and movable ----------

type SectionId = "work" | "mine" | "calendar" | "notices";
// day: when it was saved, so Notices folded away opens again the next day
type Layout = { columns: SectionId[][]; collapsed: SectionId[]; day?: string };
const LAYOUT_KEY = "home.layout.v2";
const DEFAULT_LAYOUT: Layout = { columns: [["work"], ["mine", "calendar", "notices"]], collapsed: [] };

// the saved layout, holding only the sections this person has, each once.
// Notices, folded away, is open again on a new day: every notice in view
// each day they open their dashboard (Abhishek, 28 Nov 2026)
function readLayout(have: SectionId[], today: string): Layout {
  let saved: Layout | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");
  } catch {}
  const base = saved && Array.isArray(saved.columns) && saved.columns.length === 2 ? saved : DEFAULT_LAYOUT;
  const seen = new Set<SectionId>();
  const columns = base.columns.map((col) => col.filter((s) => have.includes(s) && !seen.has(s) && seen.add(s)));
  for (const s of have) if (!seen.has(s)) columns[s === "work" ? 0 : 1].push(s);
  return { columns, collapsed: (base.collapsed ?? []).filter((s) => have.includes(s) && (s !== "notices" || base.day === today)), day: today };
}

// a section is picked up by its handle and follows the pointer, leaving a
// slot where it will land (as on the boards); the others slide out of its
// way (HomeView)
type Drag = { start: (id: SectionId, e: React.PointerEvent) => void; mount: (id: SectionId) => (el: HTMLElement | null) => void; dragging: SectionId | null };
const SLIDE = { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };

function Section({
  id,
  icon,
  title,
  aside,
  count,
  collapsed,
  onCollapse,
  grow = true,
  roomy = false,
  drag,
  children,
}: {
  id: SectionId;
  icon: React.ReactNode;
  title: string;
  aside?: React.ReactNode;
  // how many are waiting, shown even while it's folded
  count?: number;
  collapsed: boolean;
  onCollapse: () => void;
  // a list, that scrolls inside itself past a good height; or (the
  // calendar) always its own size
  grow?: boolean;
  // more room for now (a form open in it), so the form and the list under
  // it both fit rather than being cut off
  roomy?: boolean;
  // moved by hand on Home; elsewhere (the Sales home's notices) it stays put
  drag?: Drag;
  children: React.ReactNode;
}) {
  const lifted = drag?.dragging === id;
  return (
    <section
      ref={drag?.mount(id)}
      data-section={id}
      // its own height, never a share of the screen (Ashmit, 2 Dec 2026: with
      // My tasks, Calendar and Notices all open, sharing left each too little
      // to read). The page scrolls instead; a long list scrolls inside itself.
      // It never goes below its header.
      className={`relative flex min-h-[51px] flex-none flex-col rounded-2xl ${lifted ? "z-20" : ""}`}
    >
      {/* the slot it leaves while it's carried: where it will land */}
      <div aria-hidden className={`pointer-events-none absolute inset-0 rounded-2xl border border-dashed border-white/15 bg-white/[0.03] transition-opacity duration-300 motion-reduce:transition-none ${lifted ? "" : "opacity-0"}`} />
      {/* the panel itself, last: it's what the pointer carries (HomeView) */}
      <div className={`panel relative flex min-h-0 flex-1 flex-col rounded-2xl transition-[box-shadow] duration-300 ease-out ${lifted ? "shadow-[0_30px_60px_-20px_rgba(0,0,0,0.85)]" : ""}`}>
      <header className="flex shrink-0 items-center gap-2 px-4 py-3 sm:px-5">
        {drag && (
          <button
            type="button"
            onPointerDown={(e) => drag.start(id, e)}
            aria-label={`Move ${title}`}
            title="Drag to move"
            className="-ml-1.5 cursor-grab touch-none rounded-md p-1 text-muted/50 transition-colors hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical size={14} />
          </button>
        )}
        <span className="flex size-8 items-center justify-center rounded-full bg-white/[0.05] text-foreground/80 ring-1 ring-white/[0.08]">{icon}</span>
        <h2 className="mr-auto flex min-w-0 items-center gap-2 text-[15px] font-semibold tracking-tight">
          <span className="truncate">{title}</span>
          {!!count && <span className="rounded-full bg-accent/15 px-1.5 py-px text-[12px] font-medium text-accent tabular-nums">{count}</span>}
        </h2>
        {!collapsed && aside}
        <button type="button" onClick={onCollapse} aria-expanded={!collapsed} aria-label={collapsed ? `Open ${title}` : `Collapse ${title}`} className="relative rounded-full p-1.5 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5">
          <ChevronDown size={15} className={`transition-transform duration-300 ${collapsed ? "-rotate-90" : ""}`} />
        </button>
      </header>
      <div
        inert={collapsed}
        className={`grid min-h-0 transition-[grid-template-rows,opacity] duration-300 ease-out ${collapsed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]"}`}
      >
        {/* how tall before it scrolls: Work in progress nearly the screen, a
            list beside it room for six or seven, more with a form open in it */}
        <div
          className={`min-h-0 overflow-y-auto ${
            !grow ? "" : id === "work" ? "max-h-[70vh] lg:max-h-[calc(100dvh-9rem)]" : roomy ? "max-h-[min(85vh,48rem)]" : "max-h-[min(70vh,30rem)]"
          }`}
        >
          <div className="px-4 pb-4 sm:px-5">{children}</div>
        </div>
      </div>
      </div>
    </section>
  );
}

// Opens and closes by height, smoothly; what's inside stays in place
function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div inert={!open} className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0"}`}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

// ---------- rows ----------

// "3 days late", "Due today", "Due 3 Oct": the one thing about its date
// worth knowing at a glance, as a pill
function dueText(due: string | null, today: string): { text: string; pill: string } | null {
  if (!due) return null;
  if (due < today) {
    const n = daysBetween(due, today);
    return { text: `${n} ${n === 1 ? "day" : "days"} late`, pill: "bg-rose-400/15 text-rose-300" };
  }
  // white, brighter than a later date and ringed (Abhishek, 26 Oct 2026):
  // yellow pulled the eye from everything else, blue read like the rest
  if (due === today) return { text: "Due today", pill: "bg-white/[0.12] text-foreground ring-1 ring-white/[0.2]" };
  return { text: `Due ${shortDay(due)}`, pill: "bg-white/[0.07] text-foreground/70" };
}

// Every active client across the top (Ashmit, 2 Dec 2026), each opening
// its page: what's open for them, and what's late in red
function ClientStrip({ clients, newClients }: { clients: HomeClient[]; newClients: number }) {
  if (!clients.length) return null;
  return (
    <section aria-label="Active clients" className="panel shrink-0 rounded-2xl px-4 py-3">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted">Active clients</h2>
        <span className="rounded-full bg-accent/15 px-1.5 py-px text-[11px] font-medium tabular-nums text-accent">{clients.length}</span>
        {newClients > 0 && <span className="text-[11px] text-muted">+{newClients} this month</span>}
        <Link href="/clients" className="ml-auto flex items-center gap-1 text-xs text-muted transition-colors hover:text-foreground">
          All clients <ArrowUpRight size={12} />
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
        {clients.map((c) => (
          <Link
            key={c.id}
            href={`/clients/${c.slug}`}
            title={c.niche ?? undefined}
            className="flex min-w-0 items-center gap-2.5 rounded-xl bg-white/[0.03] px-2.5 py-2 ring-1 ring-white/[0.06] transition-colors hover:bg-white/[0.07]"
          >
            {c.logo ? (
              // eslint-disable-next-line @next/next/no-img-element -- the logo's own small route, as on the Clients page
              <img src={c.logo} alt="" className="photo shrink-0" style={{ width: 28, height: 28 }} />
            ) : (
              <Avatar name={c.name} size={28} />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{c.name}</span>
              <span className="block truncate text-[11px] tabular-nums text-muted">
                {c.open} open
                {c.late > 0 && <span className="text-rose-300"> · {c.late} late</span>}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

// The numbers across the top (home/numbers): each group in its own panel,
// each number opening the page behind it. Sales reads left to right, lead to
// client. Red when it needs fixing; muted at zero.
function NumberStrip({ groups, onLate }: { groups: HomeNumberGroup[]; onLate: () => void }) {
  if (!groups.length) return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-3">
      {groups.map((g) => (
        <div key={g.title} className="panel min-w-0 flex-auto rounded-2xl px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{g.title}</p>
          <div className="mt-1.5 grid grid-cols-2 gap-x-5 gap-y-2 sm:flex sm:flex-wrap sm:items-start sm:gap-x-4">
            {g.items.map((n, i) => (
              <Fragment key={n.key}>
                {g.funnel && i > 0 && <ChevronRight size={14} aria-hidden className="mt-2.5 hidden shrink-0 text-muted/40 sm:block" />}
                <Link
                  href={n.href}
                  // Late tasks is this page's own Overdue
                  onClick={n.key === "late" ? (e) => { e.preventDefault(); onLate(); } : undefined}
                  className="-mx-1.5 min-w-0 rounded-lg px-1.5 py-0.5 transition-colors hover:bg-white/[0.05]">
                  <p className={`text-xl font-semibold tabular-nums tracking-tight ${n.alarm ? "text-rose-300" : n.value === 0 ? "text-muted" : "text-foreground"}`}>{n.value}</p>
                  <p className="text-xs text-muted sm:whitespace-nowrap">{n.label}</p>
                  {n.note && <p className="text-[11px] text-muted/80 sm:whitespace-nowrap">{n.note}</p>}
                </Link>
              </Fragment>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// one piece of work as a card: what it is, a line under it, whether it's
// late, and who's on it. Late and the viewer's to answer for, a click asks
// for its new date and a reason first, as everywhere (Abhishek, 24 Oct 2026)
function WorkCard({ item, today, sub, onOpen, avatar = true }: { item: HomeItem; today: string; sub: string; onOpen: () => void; avatar?: boolean }) {
  const due = dueText(item.due, today);
  const frozen = useFrozen();
  return (
    <button
      type="button"
      {...frozen(item.id)}
      data-frozen-plain
      onPointerEnter={() => warmTask({ kind: item.source, id: item.id })}
      onClick={onOpen}
      className="panel-soft panel-hover flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{item.title}</p>
        {sub && <p className="mt-0.5 truncate text-xs text-muted">{sub}</p>}
      </div>
      {due && <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium tabular-nums ${due.pill}`}>{due.text}</span>}
      {!avatar ? null : item.person ? <Avatar name={item.person.name} size={28} /> : <span className="size-7 shrink-0 rounded-full border border-dashed border-white/15" title="Not assigned" />}
    </button>
  );
}

// a small switch between views
function Segmented({ options, value, onChange }: { options: { key: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex rounded-full bg-white/[0.04] p-1 ring-1 ring-white/[0.07]">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className="seg rounded-full px-2.5 py-0.5 text-xs font-medium"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- a task's window, opened from anywhere on Home ----------

function TaskWindow({ item, env, assignees }: { item: HomeItem; env: Env; assignees: { id: string; name: string }[] }) {
  const ref = useRef<{ open: () => void }>(null);
  // mounted afresh for each opening (see `open` in HomeView), so it opens at once
  useEffect(() => ref.current?.open(), []);
  if (item.task) {
    return (
      <TaskDetailsDialog
        ref={ref}
        task={item.task}
        clientName={item.client ?? ""}
        editors={env.editors}
        projects={env.projects}
        actingUserId={env.actingUserId}
        actingRole={env.actingRole}
        taskTags={env.taskTags}
      />
    );
  }
  return item.todo ? <WorkTaskDialog ref={ref} mode="edit" task={item.todo} projects={env.projects} actingUserId={env.actingUserId} assignees={assignees} taskTags={env.taskTags} /> : null;
}

// ---------- Home ----------

const VIEWS = [
  { key: "person", label: "Person" },
  { key: "client", label: "Client" },
  { key: "department", label: "Department" },
];
type Show = "active" | "today" | "overdue";

export function HomeView({
  greeting,
  today,
  monday,
  meId,
  showMine,
  canMeet,
  canNote,
  canForward,
  numbers = [],
  clients = [],
  newClients = 0,
  teamWork = false,
  items,
  notices,
  popup = false,
  meetings,
  calendar,
  people,
  composer,
  env,
}: {
  greeting: string;
  today: string;
  monday: string;
  meId: string;
  showMine: boolean;
  canMeet: boolean;
  canNote: boolean;
  // Level 1 and 2: remark on and forward their notices
  canForward: boolean;
  // the numbers across the top, by group (home/numbers); none for Level 3
  numbers?: HomeNumberGroup[];
  // every active client they see, as a card across the top
  clients?: HomeClient[];
  newClients?: number;
  // whether a person's name in Work in progress opens their Team work
  teamWork?: boolean;
  items: HomeItem[];
  notices: Notice[];
  // the day's first look: the notices open in a window (NoticesPopup)
  popup?: boolean;
  meetings: Meeting[];
  calendar: {
    connected: boolean;
    error: string | null;
    clientId: string;
    // their own Google Calendar beside the company's: whether they can connect
    // it here (it's really them), the account, what went wrong; why the last
    // try to connect it failed (Google's word, from the address)
    mine?: { can: boolean; shareWith: string; clientId: string; account: string | null; error: string | null; reconnect?: boolean; tasksOff?: boolean };
    connectError?: string | null;
  };
  people: { id: string; name: string }[];
  composer: { projects: Project[]; assignees: { id: string; name: string }[]; kinds: TodoKind[] };
  env: Env;
}) {
  const router = useRouter();
  const have = useMemo<SectionId[]>(() => (showMine ? ["work", "mine", "calendar", "notices"] : ["work", "calendar", "notices"]), [showMine]);
  const [layout, setLayout] = useState<Layout>(() => ({ ...DEFAULT_LAYOUT, columns: DEFAULT_LAYOUT.columns.map((c) => c.filter((s) => have.includes(s))) }));
  const [dragging, setDragging] = useState<SectionId | null>(null);
  // by person, for those who see others' work; a Member's own, by client
  const [view, setView] = useState(showMine ? "person" : "client");
  const [day, setDay] = useState(monday <= today && today < addDays(monday, 7) ? today : monday);
  const [adding, setAdding] = useState(false);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<{ key: string; n: number } | null>(null);
  // an undo (the bar at the top) can bring back what was ticked here
  useEffect(() => {
    const reset = () => setGone(new Set());
    window.addEventListener("easeus:undo", reset);
    return () => window.removeEventListener("easeus:undo", reset);
  }, []);
  // which work the list shows: everything active, due today, or overdue
  const [show, setShow] = useState<Show>("active");
  // overdue: all, or only what's been late once, twice, or 3 or more times
  const [times, setTimes] = useState(0);
  // groups folded in Work in progress, by view and name
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const fold = (k: string) => setFolded((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set(s).add(k)));
  const meetingRef = useRef<{ open: (day: string) => void }>(null);
  const fullRef = useRef<HTMLDialogElement>(null);

  // the saved layout, once in the browser (localStorage only exists after mount)
  useEffect(() => {
    const saved = readLayout(have, today);
    setLayout(saved); // eslint-disable-line react-hooks/set-state-in-effect
  }, [have, today]);
  function save(next: Layout) {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...next, day: today }));
    } catch {}
  }
  // Moving sections: the one picked up follows the pointer (pointer-events
  // off, so what's under it can be found); passing over the top or bottom
  // half of another puts it before or after that one, in either column, and
  // the rest slide to their new places from where they were
  const els = useRef(new Map<SectionId, HTMLElement>());
  const was = useRef<Map<SectionId, DOMRect> | null>(null);
  const grab = useRef<{ id: SectionId; x: number; y: number; left: number; top: number } | null>(null);
  const latest = useRef(layout);
  useEffect(() => {
    latest.current = layout;
  }, [layout]);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = null;
    // no sliding when the system asks for less motion
    if (!before || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const [id, el] of els.current) {
      const from = before.get(id);
      if (!from) continue;
      const now = el.getBoundingClientRect();
      const dx = from.left - now.left;
      const dy = from.top - now.top;
      // the one being carried is on the pointer: only its slot slides
      const moving = id === grab.current?.id ? el.firstElementChild : el;
      if (dx || dy) moving?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], SLIDE);
    }
  }, [layout]);
  function arrange(next: Layout) {
    was.current = new Map([...els.current].map(([id, el]) => [id, el.getBoundingClientRect()]));
    save(next);
  }
  const collapse = (id: SectionId) => arrange({ ...layout, collapsed: layout.collapsed.includes(id) ? layout.collapsed.filter((s) => s !== id) : [...layout.collapsed, id] });

  const drag: Drag = {
    dragging,
    // a section moved to the other column is a new element: keep the latest
    mount: (id) => (el) => {
      if (el) els.current.set(id, el);
      else els.current.delete(id);
    },
    start: (id, e) => {
      const el = els.current.get(id);
      if (!el || e.button !== 0) return;
      e.preventDefault();
      grab.current = { id, x: e.clientX, y: e.clientY, left: el.offsetLeft, top: el.offsetTop };
      setDragging(id);
      const move = (ev: PointerEvent) => {
        const g = grab.current;
        const node = g && els.current.get(g.id);
        if (!g || !node) return;
        // under the pointer wherever its place in the layout has gone; the
        // section stays there as the slot, and its panel is what moves
        node.style.pointerEvents = "none";
        (node.lastElementChild as HTMLElement).style.transform = `translate(${ev.clientX - g.x - (node.offsetLeft - g.left)}px, ${ev.clientY - g.y - (node.offsetTop - g.top)}px) scale(1.01)`;
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const over = under?.closest<HTMLElement>("[data-section]");
        const column = under?.closest<HTMLElement>("[data-column]");
        const cur = latest.current;
        const columns = cur.columns.map((c) => c.filter((s) => s !== g.id));
        if (over) {
          const target = over.dataset.section as SectionId;
          const r = over.getBoundingClientRect();
          const col = columns.find((c) => c.includes(target))!;
          col.splice(col.indexOf(target) + (ev.clientY > r.top + r.height / 2 ? 1 : 0), 0, g.id);
        } else if (column && !cur.columns[Number(column.dataset.column)].includes(g.id)) {
          columns[Number(column.dataset.column)].push(g.id);
        } else return;
        if (JSON.stringify(columns) !== JSON.stringify(cur.columns)) arrange({ ...cur, columns });
      };
      const drop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", drop);
        window.removeEventListener("pointercancel", drop);
        const node = grab.current && els.current.get(grab.current.id);
        grab.current = null;
        setDragging(null);
        if (!node) return;
        // settle into its place, over the slot
        const panel = node.lastElementChild as HTMLElement;
        const from = panel.style.transform;
        panel.style.transform = "";
        node.style.pointerEvents = "";
        if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches) panel.animate([{ transform: from }, { transform: "none" }], SLIDE);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", drop);
      window.addEventListener("pointercancel", drop);
    },
  };

  const live = useMemo(() => items.filter((i) => !gone.has(i.key)), [items, gone]);
  const open = (key: string) => setOpened((o) => ({ key, n: (o?.n ?? 0) + 1 }));
  const openItem = opened && items.find((i) => i.key === opened.key);

  const overdue = useMemo(() => live.filter((i) => i.due && i.due < today), [live, today]);
  const dueToday = useMemo(() => live.filter((i) => i.due === today), [live, today]);

  // how many times an overdue task has been late (this time included), 3 and up together
  const lateTimes = (i: HomeItem) => Math.min(Math.max(i.strikes, 1), 3);
  // the work shown (overdue narrowed by how often it's been late), grouped
  // the chosen way, busiest first, oldest date first in each
  const groups = useMemo(() => {
    const list = show === "today" ? dueToday : show === "overdue" ? overdue.filter((i) => times === 0 || lateTimes(i) === times) : live;
    const keyOf = (i: HomeItem) => (view === "client" ? (i.client ?? ADMIN_TASKS) : view === "department" ? (i.department ?? "No department") : (i.person?.name ?? "Not assigned"));
    const byDue = (a: HomeItem, b: HomeItem) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
    const map = new Map<string, HomeItem[]>();
    for (const i of list) map.set(keyOf(i), [...(map.get(keyOf(i)) ?? []), i]);
    return [...map.entries()].map(([name, items]) => ({ name, items: items.sort(byDue) })).sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
  }, [live, dueToday, overdue, show, view, times]);
  const LATE_FILTERS = [
    { key: 0, label: "All" },
    { key: 1, label: "Late once" },
    { key: 2, label: "Late twice" },
    { key: 3, label: "Late 3 or more times" },
  ];

  const mine = live.filter((i) => i.person?.id === meId).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  const days = Array.from({ length: 7 }, (_, n) => addDays(monday, n));
  const shownDay = days.includes(day) ? day : days.includes(today) ? today : monday;

  // overdue work asks for a new date before it's ticked off or opened, as in
  // My tasks (FrozenTasks), in Work in progress too (WorkCard)
  const frozen = useFrozen();
  // why a tick didn't go through, under your list (it used to just come back)
  const [tickError, setTickError] = useState<string | null>(null);
  const { prompt: linkPrompt, ask: askLink } = useDriveLinkPrompt();
  async function tick(item: HomeItem) {
    setTickError(null);
    setGone((g) => new Set(g).add(item.key));
    // failed outright (offline) as well as refused: it comes back
    const res = await (item.source === "work" ? moveWorkTask(item.id, "done", item.todo?.sortOrder ?? 0) : tickTask(item.id)).catch(() => ({ error: "That didn't go through. Check your connection and try again." }));
    if (res.error) {
      setGone((g) => new Set([...g].filter((k) => k !== item.key)));
      // a production task with no final Drive link: asked for here, or it
      // goes to the client for approval and stays on the list
      const offer = (res as TaskFormState).needsDriveLink;
      if (!offer) setTickError(res.error);
      else if ((await askLink(item.id, offer)) === "delivered") setGone((g) => new Set(g).add(item.key));
    }
    router.refresh();
  }

  const toggles: { key: Show; value: number; label: string; late?: boolean }[] = [
    { key: "active", value: live.length, label: "Active" },
    { key: "today", value: dueToday.length, label: "Due today" },
    { key: "overdue", value: overdue.length, label: "Overdue", late: true },
  ];

  // what's under each card's title: whatever the grouping doesn't already say
  // (nothing for a Member: it's all their own work, by client)
  const subOf = (i: HomeItem) => (!showMine ? "" : view === "client" ? (i.person?.name ?? "Not assigned") : [i.client ?? ADMIN_TASKS, view === "department" && i.person?.name].filter(Boolean).join(" · "));
  // the work, as the section shows it and (wide) as the full-screen view does
  const workBody = (wide: boolean) => (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {/* which work: everything active, due today, or overdue */}
        <div role="tablist" aria-label="Show" className="flex rounded-full bg-white/[0.04] p-1 ring-1 ring-white/[0.07]">
          {toggles.map((t) => {
            const on = show === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setShow(t.key)}
                className="seg flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
              >
                {t.label}
                <span className={`tabular-nums ${on ? "text-accent" : "opacity-70"}`}>{t.value}</span>
              </button>
            );
          })}
        </div>
        {/* grouped by client, department or person: for those who see others' work */}
        {showMine && <Segmented options={VIEWS} value={view} onChange={setView} />}
      </div>
      {show === "overdue" && overdue.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {LATE_FILTERS.map((f) => {
            const n = f.key ? overdue.filter((i) => lateTimes(i) === f.key).length : overdue.length;
            if (f.key && !n) return null;
            const on = times === f.key;
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={on}
                onClick={() => setTimes(f.key)}
                className="chip flex items-center gap-1.5 rounded-full px-3 py-1 text-xs"
              >
                {f.label}
                <span className={`tabular-nums ${on ? "text-accent" : "opacity-70"}`}>{n}</span>
              </button>
            );
          })}
        </div>
      )}
      {groups.length === 0 ? (
        <p className="px-1 py-2 text-sm text-muted">{show === "today" ? "Nothing due today." : show === "overdue" ? "Nothing overdue." : "Nothing in progress."}</p>
      ) : (
        <div key={`${show}:${view}:${times}`} className={`fade-in ${wide ? "grid items-start gap-3 md:grid-cols-2 2xl:grid-cols-3" : "flex flex-col gap-3"}`}>
          {/* each group its own panel, headed by who or what it is */}
          {groups.map((g) => {
            const person = showMine && view === "person" ? g.items[0].person : null;
            const k = `${view}:${g.name}`;
            const isOpen = !folded.has(k);
            return (
              <div key={g.name} className="rounded-[1.25rem] bg-white/[0.025] p-2 ring-1 ring-white/[0.06]">
                <div className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5">
                  {/* a person's name opens their Team work (Ashmit, 2 Dec 2026); the rest folds */}
                  {person && teamWork ? (
                    <Link href={`/team-work?person=${person.id}`} title={`Open ${person.name}'s work`} className="group/name flex min-w-0 items-center gap-2.5">
                      <Avatar name={person.name} size={28} />
                      <span className="truncate text-base font-semibold tracking-tight underline-offset-4 group-hover/name:underline">{g.name}</span>
                      <ArrowUpRight size={13} className="shrink-0 text-muted opacity-0 transition-opacity group-hover/name:opacity-100" />
                    </Link>
                  ) : (
                    <>
                      {person && <Avatar name={person.name} size={28} />}
                      <span className="truncate text-base font-semibold tracking-tight">{g.name}</span>
                    </>
                  )}
                  <button type="button" onClick={() => fold(k)} aria-expanded={isOpen} aria-label={`${isOpen ? "Fold" : "Open"} ${g.name}`} className="flex flex-1 items-center gap-2.5 self-stretch text-left">
                    <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-xs font-medium tabular-nums text-muted">{g.items.length}</span>
                    <ChevronDown size={15} className={`ml-auto shrink-0 text-muted transition-transform duration-300 ${isOpen ? "" : "-rotate-90"}`} />
                  </button>
                </div>
                {/* its work, card under card, as in My tasks */}
                <Fold open={isOpen}>
                  <div className="pt-1.5">
                    <div className="flex flex-col gap-2">
                      {g.items.map((i) => (
                        <WorkCard key={i.key} item={i} today={today} sub={subOf(i)} onOpen={() => open(i.key)} avatar={!person} />
                      ))}
                    </div>
                  </div>
                </Fold>
              </div>
            );
          })}
        </div>
      )}
    </>
  );

  const sections: Record<SectionId, React.ReactNode> = {
    work: (
      <Section
        key="work"
        id="work"
        icon={<Layers size={15} />}
        title={showMine ? "Work in progress" : "My work"}
        aside={
          <button type="button" onClick={() => fullRef.current?.showModal()} aria-label="Full screen" title="Full screen" className="relative rounded-full p-1.5 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5">
            <Maximize2 size={14} />
          </button>
        }
        collapsed={layout.collapsed.includes("work")}
        onCollapse={() => collapse("work")}
        drag={drag}
      >
        {workBody(false)}
      </Section>
    ),
    mine: (
      <Section
        key="mine"
        id="mine"
        icon={<ListChecks size={15} />}
        title="My tasks"
        aside={
          <Link href="/my-tasks" className="flex items-center gap-0.5 text-xs text-muted transition-colors hover:text-foreground">
            Open list <ArrowUpRight size={13} />
          </Link>
        }
        collapsed={layout.collapsed.includes("mine")}
        onCollapse={() => collapse("mine")}
        roomy={adding}
        drag={drag}
      >
        {adding && (
          <div className="mb-3">
            <Composer kinds={composer.kinds} projects={composer.projects} assignees={composer.assignees} actingUserId={meId} actingRole={env.actingRole} startOpen onClose={() => setAdding(false)} />
          </div>
        )}
        {mine.length === 0 ? (
          !adding && <p className="px-1 py-2 text-sm text-muted">Nothing on your list.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {mine.map((i) => {
              // Level 1 and 2 tick any of theirs off, no queues (My tasks too)
              const tickable = i.source === "work" || i.workflow === "todo" || env.actingRole !== "employee";
              const due = dueText(i.due, today);
              return (
                <div key={i.key} {...frozen(i.id)} data-frozen-plain onPointerEnter={() => warmTask({ kind: i.source, id: i.id })} className="panel-soft panel-hover flex items-center gap-3 rounded-2xl px-4 py-3">
                  {tickable ? (
                    <button
                      type="button"
                      aria-label="Mark done"
                      onClick={() => tick(i)}
                      className="relative flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-muted/50 text-transparent transition-colors hover:border-accent hover:text-accent pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
                    >
                      <Check size={11} strokeWidth={3} />
                    </button>
                  ) : (
                    <span className="size-[18px] shrink-0 rounded-full border-[1.5px] border-dashed border-muted/40" />
                  )}
                  <button type="button" onClick={() => open(i.key)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-sm font-medium">{i.title}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted">{i.client ?? ADMIN_TASKS}</span>
                  </button>
                  {due && <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium tabular-nums ${due.pill}`}>{due.text}</span>}
                </div>
              );
            })}
          </div>
        )}
        {tickError && <p className="fade-in mt-2 px-1 text-sm text-red-300">{tickError}</p>}
        {linkPrompt}
      </Section>
    ),
    calendar: (
      <CalendarSection
        key="calendar"
        today={today}
        monday={monday}
        day={shownDay}
        setDay={setDay}
        meetings={meetings}
        calendar={calendar}
        collapsed={layout.collapsed.includes("calendar")}
        onCollapse={() => collapse("calendar")}
        drag={drag}
      />
    ),
    notices: (
      <NoticesSection
        key="notices"
        notices={notices}
        canNote={canNote}
        canForward={canForward}
        people={people.filter((p) => p.id !== meId)}
        assignees={composer.assignees}
        meId={meId}
        today={today}
        onOpen={(key) => items.some((i) => i.key === key) && open(key)}
        collapsed={layout.collapsed.includes("notices")}
        onCollapse={() => collapse("notices")}
        drag={drag}
      />
    ),
  };

  return (
    // as tall as it needs: the page scrolls, and a long list inside its section
    <div className="relative isolate flex flex-col gap-4">
      <header className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-4 pt-1">
        <div className="mr-auto min-w-0">
          <p className="greet-in text-sm text-muted">
            {WEEKDAY[weekday(today)]}, {Number(today.slice(8, 10))} {MONTH[Number(today.slice(5, 7)) - 1].slice(0, 3)}
          </p>
          <h1 className="greet-in mt-1.5 text-2xl font-semibold tracking-tight sm:text-3xl" style={{ animationDelay: "80ms" }}>
            {greeting}
          </h1>
        </div>
        <div className="flex gap-2">
          {showMine && (
            <button
              type="button"
              onClick={() => {
                setAdding(true);
                if (layout.collapsed.includes("mine")) collapse("mine");
              }}
              className={ADD_BUTTON}
            >
              <PlusBadge /> New task
            </button>
          )}
          {canMeet && (
            <button type="button" onClick={() => meetingRef.current?.open(shownDay)} className={ADD_BUTTON}>
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent transition-colors group-hover/add:bg-accent/25">
                <Video size={11} />
              </span>
              New meeting
            </button>
          )}
        </div>
      </header>

      <ClientStrip clients={clients} newClients={newClients} />

      <NumberStrip
        groups={numbers}
        onLate={() => {
          setShow("overdue");
          setTimes(0);
          if (layout.collapsed.includes("work")) collapse("work");
        }}
      />

      <div className={`relative grid items-start gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] ${dragging ? "cursor-grabbing select-none" : ""}`}>
        {layout.columns.map((col, i) => (
          <div
            key={i}
            data-column={i}
            // an empty column is open space: a section carried there shows its slot
            className={`flex min-h-0 flex-col gap-4 ${!col.length ? "max-lg:hidden lg:min-h-40" : ""}`}
          >
            {col.map((id) => sections[id])}
          </div>
        ))}
      </div>

      {popup && notices.length > 0 && <NoticesPopup notices={notices} onOpen={(key) => items.some((i) => i.key === key) && open(key)} />}
      <dialog ref={fullRef} {...closeOnBackdrop} className="glass fixed inset-3 m-0 size-auto max-h-none max-w-none overflow-hidden rounded-3xl p-0 text-foreground sm:inset-6">
        <div className="flex h-full flex-col">
          <header className="flex shrink-0 items-center gap-3 border-b border-border px-6 py-4">
            <span className="flex size-8 items-center justify-center rounded-full bg-white/[0.05] text-foreground/80 ring-1 ring-white/[0.08]">
              <Layers size={15} />
            </span>
            <h2 className="mr-auto text-base font-semibold">{showMine ? "Work in progress" : "My work"}</h2>
            <button type="button" aria-label="Close" onClick={() => fullRef.current?.close()} className="rounded-full p-1.5 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
              <X size={16} />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{workBody(true)}</div>
        </div>
      </dialog>
      {openItem && <TaskWindow key={`${opened.key}:${opened.n}`} item={openItem} env={env} assignees={composer.assignees} />}
      {canMeet && <MeetingDialog ref={meetingRef} people={people} connected={calendar.connected} />}
    </div>
  );
}

// ---------- the calendar ----------

function CalendarSection({
  today,
  monday,
  day,
  setDay,
  meetings,
  calendar,
  collapsed,
  onCollapse,
  drag,
}: {
  today: string;
  monday: string;
  day: string;
  setDay: (d: string) => void;
  meetings: Meeting[];
  calendar: {
    connected: boolean;
    error: string | null;
    clientId: string;
    // their own Google Calendar beside the company's: whether they can connect
    // it here (it's really them), the account, what went wrong; why the last
    // try to connect it failed (Google's word, from the address)
    mine?: { can: boolean; shareWith: string; clientId: string; account: string | null; error: string | null; reconnect?: boolean; tasksOff?: boolean };
    connectError?: string | null;
  };
  collapsed: boolean;
  onCollapse: () => void;
  drag: Drag;
}) {
  const days = Array.from({ length: 7 }, (_, n) => addDays(monday, n));
  const onDay = meetings.filter((m) => istDay(m.start) === day);
  const mine = calendar.mine;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // to Google's own page, in this window, and back to Home (api/google/callback)
  const connectMine = () => window.location.assign(myCalendarConsentUrl(mine?.clientId ?? "", window.location.origin));
  // their own calendar, shared with the company's account in Google Calendar
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  async function add() {
    setBusy(true);
    setAddError(null);
    const res = await shareMyCalendar(address).catch(() => ({ error: "That didn't work. Try again." }));
    setBusy(false);
    if (res.error) return setAddError(res.error);
    setAdding(false);
    router.refresh();
  }
  async function disconnect() {
    setBusy(true);
    await disconnectMyCalendar().catch(() => {});
    setBusy(false);
    router.refresh();
  }
  const arrow = "relative flex size-7 items-center justify-center rounded-full text-muted ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.06] hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5";
  return (
    <Section
      id="calendar"
      icon={<CalendarDays size={15} />}
      title="Calendar"
      grow={false}
      collapsed={collapsed}
      onCollapse={onCollapse}
      drag={drag}
      aside={
        <div className="flex items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-muted">{MONTH[Number(day.slice(5, 7)) - 1]}</span>
          <Link href={`/home?week=${addDays(monday, -7)}`} scroll={false} aria-label="Previous week" className={arrow}>
            <ChevronLeft size={14} />
          </Link>
          <Link href={`/home?week=${addDays(monday, 7)}`} scroll={false} aria-label="Next week" className={arrow}>
            <ChevronRight size={14} />
          </Link>
        </div>
      }
    >
      <div className="grid grid-cols-7 gap-1">
        {days.map((d) => {
          const on = d === day;
          const has = meetings.some((m) => istDay(m.start) === d);
          return (
            <button
              key={d}
              type="button"
              onClick={() => setDay(d)}
              aria-pressed={on}
              className={`seg flex flex-col items-center gap-1 rounded-2xl py-2 ${on ? "" : "hover:bg-white/[0.05]"}`}
            >
              <span className={`text-[11px] font-medium tracking-wide uppercase ${on ? "text-accent" : "text-muted"}`}>{WEEKDAY[weekday(d)]}</span>
              <span className={`text-base leading-none font-semibold tabular-nums ${!on && d === today ? "text-accent" : ""}`}>{Number(d.slice(8, 10))}</span>
              <span className={`size-1 rounded-full ${has ? "bg-accent" : "bg-transparent"}`} />
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex flex-col gap-2">
        {!calendar.connected && !mine?.account ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/[0.1] px-5 py-5 text-center">
            <p className="text-xs leading-relaxed text-muted">Connect your Google Calendar to see your meetings here.</p>
            <div className="flex flex-wrap justify-center gap-2">
              {mine?.can && (
                <button type="button" onClick={connectMine} className={ADD_BUTTON}>
                  <CalendarDays size={14} /> Connect my calendar
                </button>
              )}
              {calendar.clientId && (
                <button type="button" onClick={() => window.location.assign(calendarConsentUrl(calendar.clientId, window.location.origin))} className="text-xs text-muted transition-colors hover:text-foreground">
                  Connect the company calendar
                </button>
              )}
            </div>
          </div>
        ) : calendar.connected && calendar.error ? (
          <p className="rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] px-4 py-3 text-sm text-rose-200">{calendar.error}</p>
        ) : onDay.length === 0 ? (
          <p className="rounded-2xl bg-white/[0.025] px-4 py-4 text-center text-sm text-muted">No meetings {day === today ? "today" : `on ${WEEKDAY[weekday(day)]} ${shortDay(day)}`}</p>
        ) : (
          onDay.map((m) =>
            m.task ? (
              // a Google Task due that day (their own calendar): ticked off in Google
              <div key={m.id} className="flex gap-3">
                <p className="w-14 shrink-0 pt-3 text-right text-xs text-muted">Task</p>
                <a
                  href={m.link ?? "https://calendar.google.com/calendar/u/0/r/tasks"}
                  target="_blank"
                  rel="noreferrer"
                  className="relative flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-2xl bg-emerald-400/[0.07] py-2.5 pr-3 pl-4 ring-1 ring-emerald-400/20 transition-colors hover:bg-emerald-400/[0.11]"
                >
                  <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-emerald-400" />
                  <ListChecks size={14} className="shrink-0 text-emerald-300" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{m.title}</span>
                  <ArrowUpRight size={13} className="shrink-0 text-muted" />
                </a>
              </div>
            ) : (
            <div key={m.id} className="flex gap-3">
              <p className="w-14 shrink-0 pt-3 text-right text-xs text-muted tabular-nums">{m.allDay ? "All day" : clock(m.start)}</p>
              <div className="relative min-w-0 flex-1 overflow-hidden rounded-2xl bg-accent/[0.09] py-2.5 pr-3 pl-4 ring-1 ring-accent/20">
                <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-accent" />
                <p className="truncate text-sm font-medium">{m.title}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                  <Clock size={12} />
                  {m.allDay ? "All day" : `${clock(m.start)} – ${clock(m.end)}`}
                  {m.people > 0 && (
                    <>
                      <Users size={12} className="ml-1.5" /> {m.people}
                    </>
                  )}
                </p>
                {m.meet && (
                  <a href={m.meet} target="_blank" rel="noreferrer" className="mt-2 inline-flex h-7 items-center gap-1.5 rounded-full bg-white px-3 text-xs font-medium text-neutral-900 transition-opacity hover:opacity-85">
                    <Video size={12} /> Join Google Meet
                  </a>
                )}
              </div>
            </div>
            ),
          )
        )}
        {/* their own calendar (Ashmit, 2 Dec 2026): connect it here, from
            whichever Google account they use; or see which one it is */}
        {calendar.connectError && (
          <p className="rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] px-4 py-3 text-xs text-rose-200">
            Your calendar didn&apos;t connect{calendar.connectError === "access_denied" ? ": Google said no. If it said the app is blocked, ask Abhishek to add your email in Google." : `: ${calendar.connectError}`}
          </p>
        )}
        {mine?.error && <p className="rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] px-4 py-3 text-xs text-rose-200">{mine.error}</p>}
        {/* connected before it asked for every calendar and Google Tasks: once more, and they all show */}
        {mine?.reconnect && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-xs text-amber-100">
            <span className="min-w-0 flex-1">Connect once more to see all your calendars and your Google Tasks here, not just your main calendar.</span>
            <button type="button" onClick={connectMine} className={ADD_BUTTON}>
              <CalendarDays size={14} /> Connect again
            </button>
          </div>
        )}
        {mine?.tasksOff && (
          <p className="rounded-2xl bg-white/[0.03] px-4 py-3 text-xs text-muted">Your Google Tasks can&apos;t show yet: Google Tasks is switched off for the app&apos;s Google project. Abhishek can turn on the Google Tasks API in Google Cloud.</p>
        )}
        {mine?.can && (calendar.connected || mine.account !== null) && (
          <div className="mt-1 flex items-center gap-2 border-t border-white/[0.06] pt-3 text-xs text-muted">
            {mine.account !== null ? (
              <>
                <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
                <span className="min-w-0 flex-1 truncate">Your calendar{mine.account ? `: ${mine.account}` : ""}</span>
                <button type="button" onClick={disconnect} disabled={busy} className="shrink-0 transition-colors hover:text-foreground disabled:opacity-50">
                  Disconnect
                </button>
              </>
            ) : !adding ? (
              <>
                <span className="min-w-0 flex-1">See your own meetings here too</span>
                <button type="button" onClick={() => setAdding(true)} className={ADD_BUTTON}>
                  <CalendarDays size={14} /> Add my calendar
                </button>
              </>
            ) : (
              <div className="fade-in flex w-full flex-col gap-2">
                <p>
                  In Google Calendar, open Settings, pick your calendar, and under Share with specific people add <span className="text-foreground">{mine.shareWith}</span> with See all event details. Then add your calendar&apos;s email address here.
                </p>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && address && add()}
                    placeholder="you@gmail.com"
                    autoFocus
                    className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs text-foreground"
                  />
                  <button type="button" onClick={add} disabled={busy || !address} className={ADD_BUTTON}>
                    {busy ? "Adding…" : "Add"}
                  </button>
                  <button type="button" onClick={() => (setAdding(false), setAddError(null))} className="shrink-0 transition-colors hover:text-foreground">
                    Cancel
                  </button>
                </div>
                {addError && <p className="fade-in text-rose-200">{addError}</p>}
              </div>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

// ---------- notices ----------

const TONE: Record<Notice["tone"], string> = {
  rose: "bg-rose-400/10 text-rose-300",
  amber: "bg-amber-400/10 text-amber-300",
  accent: "bg-accent/10 text-accent",
  neutral: "bg-white/[0.06] text-foreground/70",
};
const NOTICE_ICON: Record<Notice["kind"], React.ReactNode> = {
  invoice: <Receipt size={14} />,
  contract: <FileSignature size={14} />,
  message: <MessageSquare size={14} />,
  note: <StickyNote size={14} />,
  overdue: <Clock size={14} />,
  shared: <UserPlus size={14} />,
};

// The day's first look (Abhishek, 29 Nov 2026): every notice, in a window
// over the dashboard, so the day starts with what's important. Closed, it's
// done for the day (noticesSeen); the Notices panel still has them all.
export function NoticesPopup({ notices, onOpen }: { notices: Notice[]; onOpen: (key: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const seen = () => {
    if (done.current) return;
    done.current = true;
    noticesSeen().catch(() => {});
  };
  return (
    <dialog
      ref={ref}
      onClose={seen}
      {...closeOnBackdrop}
      aria-labelledby="notices-popup-title"
      className="glass fixed top-1/2 left-1/2 m-0 flex max-h-[min(40rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-3xl p-0 text-foreground"
    >
      <div className="flex items-center gap-2.5 px-5 pt-5 pb-3">
        <span className="flex size-8 items-center justify-center rounded-full bg-white/[0.06] text-foreground/80">
          <Bell size={15} />
        </span>
        <h2 id="notices-popup-title" className="text-base font-semibold">
          Notices
        </h2>
        <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent tabular-nums">{notices.length}</span>
      </div>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-5 pb-2">
        {notices.map((n) => {
          const body = (
            <>
              <span className={`flex size-8 shrink-0 items-center justify-center rounded-full ${TONE[n.tone]}`}>{NOTICE_ICON[n.kind]}</span>
              <div className="min-w-0 flex-1 text-left">
                <p className="text-sm leading-snug">{n.text}</p>
                {n.sub && <p className="mt-0.5 text-xs text-muted">{n.sub}</p>}
                {n.forwardRemark && <p className="mt-1 text-xs text-foreground/75">&ldquo;{n.forwardRemark}&rdquo;</p>}
              </div>
              {(n.href || n.open) && <ArrowUpRight size={14} className="shrink-0 text-muted transition-colors group-hover:text-foreground" />}
            </>
          );
          const cls = "group panel-soft flex w-full items-center gap-3 rounded-2xl py-3 pr-3.5 pl-3.5";
          return n.href ? (
            <Link key={n.key} href={n.href} onClick={() => ref.current?.close()} className={`${cls} panel-hover`}>
              {body}
            </Link>
          ) : n.open ? (
            <button
              key={n.key}
              type="button"
              onClick={() => {
                ref.current?.close();
                onOpen(n.open!);
              }}
              className={`${cls} panel-hover`}
            >
              {body}
            </button>
          ) : (
            <div key={n.key} className={cls}>
              {body}
            </div>
          );
        })}
      </div>
      <div className="flex justify-end px-5 pt-2 pb-5">
        <button type="button" autoFocus onClick={() => ref.current?.close()} className="btn btn-glow">
          Got it
        </button>
      </div>
    </dialog>
  );
}

// What needs this person: their overdue tasks, tasks they've been added to,
// and (Level 1) invoices, contracts, client messages and their own notes.
// On Home, and on the Sales home for Sales alone (Abhishek, 3 Nov 2026).
export function NoticesSection({
  notices,
  canNote,
  canForward,
  people,
  assignees = [],
  meId = "",
  today = "",
  onOpen,
  collapsed,
  onCollapse,
  drag,
}: {
  notices: Notice[];
  canNote: boolean;
  canForward: boolean;
  people: { id: string; name: string }[];
  // who a task made from a notice can go to (Level 1 and 2), them included
  assignees?: { id: string; name: string }[];
  // Home's: Done, Task and Later on each (Sales' home keeps its ⋯ menu only)
  meId?: string;
  today?: string;
  onOpen: (key: string) => void;
  collapsed: boolean;
  onCollapse: () => void;
  drag?: Drag;
}) {
  const router = useRouter();
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // cleared: fading out, then gone at once, while the server catches up
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [gone, setGone] = useState<Set<string>>(new Set());
  const shown = notices.filter((n) => !gone.has(n.key));
  // an undo (the bar at the top) can bring back a notice cleared here
  useEffect(() => {
    const reset = () => {
      setGone(new Set());
      setLeaving(new Set());
    };
    window.addEventListener("easeus:undo", reset);
    return () => window.removeEventListener("easeus:undo", reset);
  }, []);
  // the notice being forwarded, and the remark it goes with
  const [draft, setDraft] = useState("");
  const [forwarding, setForwarding] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sent, setSent] = useState<string | null>(null);

  async function forward(n: Notice) {
    setBusy(true);
    const res = await forwardNotice(n.id ? { id: n.id } : { text: n.text }, picked, draft).catch(() => ({ error: "That didn't go through. Check your connection and try again." }));
    setBusy(false);
    if (res.error) return setError(res.error);
    setForwarding(null);
    setPicked([]);
    setSent(n.key);
    setTimeout(() => setSent((k) => (k === n.key ? null : k)), 2500);
  }

  // a saved notice goes for good; one the app works out (contracts waiting,
  // an invoice due) is hidden until what it says changes
  async function clear(n: Notice) {
    const k = n.key;
    setLeaving((s) => new Set(s).add(k));
    setTimeout(() => setGone((s) => new Set(s).add(k)), 300);
    const res = await (n.id ? clearNotice(n.id) : hideNotice(n.key, n.text)).catch(() => ({ error: "That didn't go through. Check your connection and try again." }));
    if (res.error) {
      setError(res.error);
      setGone((s) => new Set([...s].filter((x) => x !== k)));
      setLeaving((s) => new Set([...s].filter((x) => x !== k)));
    }
    router.refresh();
  }

  // Done, Later: it folds away as Clear does, and comes back if the save fails
  async function settle(n: Notice, run: () => Promise<{ error?: string }>) {
    const k = n.key;
    setLater(null);
    setLeaving((s) => new Set(s).add(k));
    setTimeout(() => setGone((s) => new Set(s).add(k)), 300);
    const res = await run().catch(() => ({ error: "That didn't go through. Check your connection and try again." }));
    if (res.error) {
      setError(res.error);
      setGone((s) => new Set([...s].filter((x) => x !== k)));
      setLeaving((s) => new Set([...s].filter((x) => x !== k)));
    }
    router.refresh();
  }
  const done = (n: Notice) => settle(n, () => noticeDone({ key: n.key, id: n.id }));
  const putOff = (n: Notice, day: string) => settle(n, () => noticeLater(n.key, day));

  // a task made from it: its name, who has it, when it's due
  const [tasking, setTasking] = useState<string | null>(null);
  const [task, setTask] = useState({ title: "", who: meId, due: today });
  const [later, setLater] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const startTask = (n: Notice) => {
    setForwarding(null);
    setLater(null);
    setTask({ title: n.taskTitle ?? n.text, who: meId, due: today });
    setTasking(n.key);
  };
  async function makeTask(n: Notice) {
    setBusy(true);
    setError(null);
    const res = await noticeToTask({ key: n.key, clientId: n.clientId }, { title: task.title, assignedToId: task.who, due: task.due }).catch(() => ({ error: "That didn't go through. Check your connection and try again." }));
    setBusy(false);
    if (res.error) return setError(res.error);
    setTasking(null);
    setMade(n.key);
    setTimeout(() => setMade((k) => (k === n.key ? null : k)), 2500);
    router.refresh();
  }
  const acts = !!today && !!meId;
  const nextMonday = acts ? addDays(today, (8 - weekday(today)) % 7 || 7) : "";
  const LATER = acts
    ? [
        { label: "Tomorrow", day: addDays(today, 1) },
        { label: "In 3 days", day: addDays(today, 3) },
        { label: "Next week", day: nextMonday },
      ]
    : [];
  const others = assignees.filter((p) => p.id !== meId);
  const CHIP = "chip flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs";

  async function add() {
    if (!text.trim()) return setWriting(false);
    setBusy(true);
    const res = await addNotice(text);
    setBusy(false);
    if (res.error) return setError(res.error);
    setText("");
    setWriting(false);
    setError(null);
    router.refresh();
  }

  return (
    <Section
      id="notices"
      icon={<Bell size={15} />}
      title="Notices"
      count={shown.length}
      collapsed={collapsed}
      onCollapse={onCollapse}
      drag={drag}
      aside={
        canNote &&
        !writing && (
          <button type="button" onClick={() => setWriting(true)} className="flex items-center gap-1 text-xs text-muted transition-colors hover:text-foreground">
            <Plus size={13} /> Add
          </button>
        )
      }
    >
      {writing && (
        <div className="fade-in mb-3 flex items-center gap-2 rounded-2xl bg-white/[0.04] px-4 py-2.5 ring-1 ring-white/[0.08]">
          <input
            autoFocus
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              else if (e.key === "Escape") setWriting(false);
            }}
            placeholder="A reminder, a deadline, anything, then Enter"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none! placeholder:text-muted/60"
          />
          <button type="button" onClick={() => setWriting(false)} aria-label="Cancel" className="text-muted hover:text-foreground">
            <X size={14} />
          </button>
        </div>
      )}
      {error && <p className="mb-2 text-xs text-red-300">{error}</p>}
      {shown.length === 0 ? (
        !writing && <p className="px-1 py-2 text-sm text-muted">All clear.</p>
      ) : (
        <div className="flex flex-col">
          {shown.map((n) => {
            const body = (
              <>
                <span className={`flex size-8 shrink-0 items-center justify-center rounded-full ${TONE[n.tone]}`}>{NOTICE_ICON[n.kind]}</span>
                <div className="min-w-0 flex-1 text-left">
                  <p className="text-sm leading-snug">
                    {n.fresh && <span className="mr-1.5 mb-0.5 inline-block size-1.5 rounded-full bg-accent align-middle" aria-label="New" />}
                    {n.text}
                  </p>
                  {n.sub && <p className="mt-0.5 text-xs text-muted">{n.sub}</p>}
                  {/* passed on with a remark: the forwarder's words */}
                  {n.forwardRemark && <p className="mt-1 text-xs text-foreground/75">&ldquo;{n.forwardRemark}&rdquo;</p>}
                  {sent === n.key && <p className="fade-in mt-1 text-xs text-emerald-300">Forwarded</p>}
                </div>
                {n.href && <ArrowUpRight size={14} className="shrink-0 text-muted transition-colors group-hover:text-foreground" />}
              </>
            );
            // room on the right for its ⋯ menu
            const cls = "group panel-soft panel-hover flex w-full items-center gap-3 rounded-2xl py-3 pr-12 pl-3.5";
            const card = n.href ? (
              <Link href={n.href} className={cls}>
                {body}
              </Link>
            ) : n.open ? (
              <button type="button" onClick={() => onOpen(n.open!)} className={cls}>
                {body}
              </button>
            ) : (
              <div className={cls}>{body}</div>
            );
            // cleared: it folds away and the ones below move up
            return (
              <Fold key={n.key} open={!leaving.has(n.key)}>
                <div className="pb-1.5">
                  <div className="relative">
                    {card}
                    {/* what can be done with it, in a menu at its corner (beside the card's link, not in it) */}
                    <div className="absolute top-2 right-2">
                      {/* everything to do with it, in one place (Ashmit, 2 Dec 2026):
                          Done, a task, Later, Forward with a remark; no Dismiss, and no
                          remark on its own: a remark goes to someone, with Forward */}
                      <MoreMenu label="Notice options" width={200} height={190}>
                        {(close) => (
                          <>
                            {acts && (
                              <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); done(n); }}>
                                <Check size={14} className="text-muted" /> {n.doneLabel ?? "Done"}
                              </button>
                            )}
                            {acts && canForward && !n.task && (
                              <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); startTask(n); }}>
                                <Plus size={14} className="text-muted" /> Make a task
                              </button>
                            )}
                            {acts && (
                              <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); setTasking(null); setForwarding(null); setLater(n.key); }}>
                                <Clock size={14} className="text-muted" /> Later
                              </button>
                            )}
                            {canForward && (
                              <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); setTasking(null); setLater(null); setPicked([]); setDraft(""); setForwarding(n.key); }}>
                                <Forward size={14} className="text-muted" /> Forward with a remark
                              </button>
                            )}
                            {/* Sales' home, without Done, Task and Later: clearing stays */}
                            {!acts && (
                              <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); clear(n); }}>
                                <Check size={14} className="text-muted" /> Done
                              </button>
                            )}
                          </>
                        )}
                      </MoreMenu>
                    </div>
                  </div>
                  {/* made into a task: who has it, and when it's due (red once late) */}
                  {acts && (n.task || made === n.key) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-1">
                      {n.task && (
                        <span className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs ${n.task.late ? "bg-rose-400/15 text-rose-300" : "bg-white/[0.05] text-foreground/80"}`}>
                          <ListChecks size={12} />
                          Task: {n.task.who}
                          {n.task.due && ` · due ${n.task.due === today ? "today" : shortDay(n.task.due)}`}
                          {n.task.late && " · late"}
                        </span>
                      )}
                      {made === n.key && <span className="fade-in text-xs text-emerald-300">Task made</span>}
                    </div>
                  )}
                  {/* Later: when it should come back */}
                  <Fold open={later === n.key}>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-2.5">
                      <span className="px-1 text-xs text-muted">Back on</span>
                      {LATER.map((l) => (
                        <button key={l.label} type="button" onClick={() => putOff(n, l.day)} className={CHIP} title={`${WEEKDAY[weekday(l.day)]} ${shortDay(l.day)}`}>
                          {l.label}
                        </button>
                      ))}
                      {later === n.key && <DatePicker value="" onChange={(d) => d && putOff(n, d)} placeholder="Pick a day" />}
                      <button type="button" onClick={() => setLater(null)} aria-label="Cancel" className="ml-auto px-1 text-muted hover:text-foreground">
                        <X size={14} />
                      </button>
                    </div>
                  </Fold>
                  {/* a task made from it: its name, who has it, when it's due */}
                  <Fold open={tasking === n.key}>
                    {tasking === n.key && (
                      <div className="mt-1.5 flex flex-col gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3">
                        <input
                          autoFocus
                          value={task.title}
                          disabled={busy}
                          onChange={(e) => setTask((t) => ({ ...t, title: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") makeTask(n);
                            else if (e.key === "Escape") setTasking(null);
                          }}
                          placeholder="What needs doing"
                          className="w-full rounded-xl bg-white/[0.04] px-3 py-2 text-sm ring-1 ring-white/[0.08] outline-none! placeholder:text-muted/60 focus:ring-white/[0.18]"
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="w-9 text-xs text-muted">For</span>
                          {[{ id: meId, name: "Me" }, ...others].map((p) => (
                            <button key={p.id} type="button" aria-pressed={task.who === p.id} onClick={() => setTask((t) => ({ ...t, who: p.id }))} className="chip flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-0.5 text-xs">
                              <Avatar name={p.id === meId ? "Me" : p.name} size={18} presence={false} />
                              {p.id === meId ? "Me" : p.name.split(" ")[0]}
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="w-9 text-xs text-muted">Due</span>
                          {[
                            { label: "Today", day: today },
                            { label: "Tomorrow", day: addDays(today, 1) },
                          ].map((d) => (
                            <button key={d.label} type="button" aria-pressed={task.due === d.day} onClick={() => setTask((t) => ({ ...t, due: d.day }))} className={CHIP}>
                              {d.label}
                            </button>
                          ))}
                          <DatePicker value={task.due} onChange={(d) => setTask((t) => ({ ...t, due: d }))} placeholder="Pick a day" />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => setTasking(null)} className="btn btn-sm btn-ghost">
                            Cancel
                          </button>
                          <button type="button" onClick={() => makeTask(n)} disabled={busy || !task.title.trim()} className="btn btn-sm btn-glow disabled:opacity-50">
                            <Plus size={13} /> {busy ? "Making…" : task.who === meId ? "Add to my tasks" : `Give to ${others.find((p) => p.id === task.who)?.name.split(" ")[0] ?? "them"}`}
                          </button>
                        </div>
                      </div>
                    )}
                  </Fold>
                  {/* passed on to whoever's picked */}
                  <Fold open={forwarding === n.key}>
                    <div className="mt-1.5 flex flex-col gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3">
                      {/* what they should do with it: sent with it */}
                      {forwarding === n.key && (
                        <input
                          autoFocus
                          value={draft}
                          disabled={busy}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => e.key === "Escape" && setForwarding(null)}
                          placeholder="Your remark: what they should do with it"
                          className="w-full rounded-xl bg-white/[0.04] px-3 py-2 text-sm ring-1 ring-white/[0.08] outline-none! placeholder:text-muted/60 focus:ring-white/[0.18]"
                        />
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {people.map((p) => {
                          const on = picked.includes(p.id);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => setPicked((all) => (on ? all.filter((x) => x !== p.id) : [...all, p.id]))}
                              className="chip flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-0.5 text-xs"
                            >
                              <Avatar name={p.name} size={18} presence={false} />
                              {p.name.split(" ")[0]}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setForwarding(null)} className="btn btn-sm btn-ghost">
                          Cancel
                        </button>
                        <button type="button" onClick={() => forward(n)} disabled={busy || !picked.length} className="btn btn-sm btn-glow disabled:opacity-50">
                          <Forward size={13} /> {busy ? "Forwarding…" : "Forward"}
                        </button>
                      </div>
                    </div>
                  </Fold>
                </div>
              </Fold>
            );
          })}
        </div>
      )}
    </Section>
  );
}

// ---------- a new meeting ----------

// 7:00 am to 10:00 pm, every half hour
const TIMES = Array.from({ length: 31 }, (_, n) => {
  const h = 7 + Math.floor(n / 2);
  const m = n % 2 ? "30" : "00";
  return { value: `${String(h).padStart(2, "0")}:${m}`, label: `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}` };
});
const LENGTHS = [
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "45", label: "45 min" },
  { value: "60", label: "1 hour" },
  { value: "90", label: "1½ hours" },
  { value: "120", label: "2 hours" },
];

// A town hall or group meeting: into Google Calendar, with a Meet link and
// an invite to everyone picked
function MeetingDialog({ ref, people, connected }: { ref: React.Ref<{ open: (day: string) => void }>; people: { id: string; name: string }[]; connected: boolean }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [f, setF] = useState({ title: "", day: "", time: "11:00", minutes: "30", people: [] as string[], note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => setF((cur) => ({ ...cur, ...patch }));

  // the handle Home opens it by, on the day the calendar is showing
  useImperativeHandle(ref, () => ({
    open: (day) => {
      setF({ title: "", day, time: "11:00", minutes: "30", people: [], note: "" });
      setError(null);
      dialogRef.current?.showModal();
    },
  }));

  const everyone = f.people.length === people.length;
  async function save() {
    setBusy(true);
    setError(null);
    const res = await scheduleMeeting({ ...f, minutes: Number(f.minutes) });
    setBusy(false);
    if (res.error) return setError(res.error);
    dialogRef.current?.close();
    router.refresh();
  }

  const field = "w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground";
  const label = "flex min-w-0 flex-col gap-1 text-xs text-muted";

  return (
    <dialog
      ref={dialogRef}
      {...closeOnBackdrop}
      className="glass fixed top-1/2 left-1/2 m-0 max-h-[calc(100dvh-2rem)] lg:max-h-[min(40rem,calc(100vh-2rem))] w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-0 text-foreground"
    >
      <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
        <div>
          <h2 className="text-base font-semibold">New meeting</h2>
          <p className="mt-0.5 text-xs text-muted">Added to easeus.media@gmail.com&apos;s calendar with a Google Meet link. Everyone picked gets an invite.</p>
        </div>
        <button type="button" aria-label="Close" onClick={() => dialogRef.current?.close()} className="rounded-md p-1 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
          <X size={16} />
        </button>
      </header>
      <div className="flex flex-col gap-4 px-5 py-4">
        <label className={label}>
          Name
          <input value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="Town hall" className={field} />
        </label>
        <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-2">
          <div className={`${label} max-sm:col-span-2`}>
            Day
            <DatePicker value={f.day} onChange={(v) => set({ day: v })} clearable={false} />
          </div>
          <div className={label}>
            Time
            <Dropdown value={f.time} onChange={(v) => set({ time: v })} options={TIMES} />
          </div>
          <div className={label}>
            Length
            <Dropdown value={f.minutes} onChange={(v) => set({ minutes: v })} options={LENGTHS} />
          </div>
        </div>
        <div className={label}>
          <span className="flex items-center justify-between">
            People
            <button type="button" onClick={() => set({ people: everyone ? [] : people.map((p) => p.id) })} className="text-xs text-accent hover:underline">
              {everyone ? "Clear" : "Everyone"}
            </button>
          </span>
          <div className="flex flex-wrap gap-1.5">
            {people.map((p) => {
              const on = f.people.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ people: on ? f.people.filter((x) => x !== p.id) : [...f.people, p.id] })}
                  className="chip flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1 text-xs"
                >
                  <Avatar name={p.name} size={18} presence={false} />
                  {p.name.split(" ")[0]}
                </button>
              );
            })}
          </div>
        </div>
        <label className={label}>
          Note
          <textarea value={f.note} onChange={(e) => set({ note: e.target.value })} rows={2} placeholder="What it's about" className={field} />
        </label>
        {!connected && <p className="text-xs text-amber-200">Connect Google Calendar first, from the Calendar card on Home.</p>}
        {error && <p className="text-xs text-red-300">{error}</p>}
      </div>
      <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
        <button type="button" onClick={() => dialogRef.current?.close()} className="btn btn-sm btn-ghost">
          Cancel
        </button>
        <button type="button" onClick={save} disabled={busy || !connected || !f.title.trim() || !f.day} className="btn btn-sm btn-glow disabled:opacity-50">
          {busy ? "Scheduling…" : "Schedule"}
        </button>
      </footer>
    </dialog>
  );
}
