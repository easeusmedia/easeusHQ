"use client";

import Image from "next/image";
import { PrefetchLink } from "./PrefetchLink";
import { usePathname } from "next/navigation";
import { createElement, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Clapperboard, CloudFog, Eye, House, BriefcaseBusiness, ListChecks, Menu, UsersRound, Building2, PanelLeft, LogOut, Plug, ChartColumn, FileSignature, ChevronDown, ChevronUp, Wallet, Gauge, Layers, LayoutGrid, Magnet, Mail, Mic, Send, Stethoscope, TrendingUp, UserCog, UserPlus, type LucideIcon } from "lucide-react";
import { AccountDialog } from "./AccountDialog";
import { Avatar } from "./TaskCard";
import { viewAs } from "./viewAs";
import { setTheme, type Theme } from "./theme";

import { Reveal } from "./Reveal";
import { isActive } from "./sidebarActive";
import { CLIENTS_SECTION, useActiveClient } from "./clients/clientsPanel";
import { clientHref } from "@/lib/slug";
import { readConsent, saveTheme } from "@/lib/consent";
import type { Side } from "@/lib/scope";

// logo: the logo's own address (see clientLogoSrc), not the image itself
export type SidebarClient = { id: string; slug: string; name: string; logo: string | null };
// a department's section, or a section's portal, with its own address
// (person: someone's own portal, with their photo rather than an icon)
export type SidebarSpace = { id: string; slug: string; name: string; href: string; person?: boolean; children?: SidebarSpace[] };
// a row in a tree: a client, a department, or a page nested under one
type TreeItem = { id: string; slug: string; name: string; logo?: string | null; href?: string; children?: TreeItem[]; icon?: LucideIcon };

// Chosen for what each destination actually is, not just for variety. The
// two that mattered most: Clients and People were Users2 and Users — near
// identical glyphs for "companies we work for" and "people who work here",
// which is the one pair you never want ambiguous. They're a building and a
// group of people now.
const MAIN = [
  // clients first: everyone sees them — what the agency is working on
  // isn't privileged information inside the agency
  { href: "/clients", label: "Clients", hint: "All clients and their projects", Icon: Building2 },
  // a kanban board, because that is literally what it is
  // Operations' one department page (Abhishek, 3 Nov 2026): Production's
  // board, not every department; the rest stay in Settings for the logic
  { href: "/org/production", label: "Production", hint: "Video and design queues", Icon: Clapperboard },
  // your own tasks only — the whole team's work is on the Board
  { href: "/my-tasks", label: "My tasks", hint: "Everything assigned to you", Icon: ListChecks },
  // everyone's current and finished work, a person at a time (History until 26 Oct 2026)
  { href: "/team-work", label: "Team work", hint: "Everyone's current and past work", Icon: BriefcaseBusiness },
  // Chat (/chat) is off the sidebar until it's built out (Abhishek, 3 Nov 2026)
];

// Sales' own pages, by what they hold: the leads sheet, outreach, podcasts, doctors
const PORTAL_MARKS: [RegExp, LucideIcon][] = [
  [/outreach/i, Send],
  [/lead/i, Magnet],
  [/podcast/i, Mic],
  [/doctor/i, Stethoscope],
  [/^to assign$/i, UserPlus],
];
const portalMark = (name: string, other: LucideIcon = LayoutGrid): LucideIcon => PORTAL_MARKS.find(([key]) => key.test(name))?.[1] ?? other;
// a Sales page's row: its own mark, or the person's photo, and the ones under it
const salesItem = (s: SidebarSpace): TreeItem => ({ id: s.id, slug: s.slug, name: s.name, href: s.href, icon: s.person ? undefined : portalMark(s.name), children: s.children?.map(salesItem) });
const SALES_HOME = "/org/sales";

// the rows' own shape; `selected` (globals.css) is the dark gradient pill.
// Every row carries the same transparent 1px border the pill has, so the
// icon doesn't shift a pixel when its row becomes the selected one.
const ROW = "border border-transparent";
// near-white at rest, full white on hover (12 Oct 2026: grey read as faded)
const IDLE = "text-foreground/90 hover:bg-white/[0.04] hover:text-foreground";

const COOKIE_NAME = "tasks-sidebar-open";

// Phones and tablets (below lg): the sidebar is a drawer over the page,
// always laid out open, and opened from a round button at the bottom left
const SMALL = "(max-width: 1023px)";
const onResize = (cb: () => void) => {
  const m = window.matchMedia(SMALL);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};


// Collapsed, the rail is icons only; this names each one the moment the
// pointer is on it. The browser's own title tooltip did the job in theory,
// but it takes a second or more to appear, so in practice nobody saw it.
// Hidden from screen readers — the row's own (faded) label already names it.
function Tip({ show, label, hint }: { show: boolean; label: string; hint?: string }) {
  if (!show) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute left-full top-1/2 ml-5 -translate-x-1 -translate-y-1/2 whitespace-nowrap panel float-panel rounded-xl px-2.5 py-1.5 text-left opacity-0 transition-[opacity,translate] duration-200 ease-out group-hover/tip:translate-x-0 group-hover/tip:opacity-100 group-focus-visible/tip:translate-x-0 group-focus-visible/tip:opacity-100"
    >
      <span className="block text-xs font-medium text-foreground">{label}</span>
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </span>
  );
}

// always mounted, never conditionally rendered — fading opacity/max-width
// in sync with the nav's own width transition is what makes open/collapse
// look like one continuous motion instead of the label just popping away
// mid-animation
function FadeLabel({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <span
      className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200 ease-in-out ${
        open ? "max-w-[140px] opacity-100" : "max-w-0 opacity-0"
      }`}
    >
      {children}
    </span>
  );
}

// The current clients under the Clients item, joined by a line that runs
// down from it and curves into each row; the one you're on is the selected
// pill, and the line to it is lit. A department's sections and their
// portals hang beneath it the same way, unfolded while you're inside it (a
// chevron on any row with more beneath it folds or unfolds them by hand):
// the deepest one you're on is the pill, the rows above it lead to it.
const NESTED_ICON = [null, Layers, LayoutGrid];
function ClientTree({
  clients,
  current,
  pathname = "",
  depth = 0,
}: {
  clients: TreeItem[];
  current: string | null;
  pathname?: string;
  depth?: number;
}) {
  const at = clients.findIndex((c) => c.slug === current);
  const Icon = NESTED_ICON[depth];
  // rows folded or unfolded by hand; the rest follow where you are
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  // the row the pointer rests on opens too, after a beat (so sweeping past
  // rows doesn't flicker them open) and folds back a beat after it leaves
  // the row and everything under it
  const [hovered, setHovered] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTo = (id: string | null, wait: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHovered(id), wait);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <ul>
      {clients.map((c, i) => {
        const on = i === at;
        const kids = c.children ?? [];
        // the page you're on is further in: this row leads to it
        const inner = on ? kids.find((k) => k.href && isActive(k.href, pathname)) : undefined;
        const shown = kids.length > 0 && (hovered === c.id || (unfolded[c.id] ?? on));
        return (
          <li
            key={c.id}
            className="relative pb-1"
            onPointerEnter={kids.length ? (e) => e.pointerType === "mouse" && hoverTo(c.id, 180) : undefined}
            onPointerLeave={kids.length ? (e) => e.pointerType === "mouse" && hoverTo(null, 250) : undefined}
          >
            {/* the line down to this row, curving into it on the 32px row's centre line */}
            <span
              className={`absolute left-0 top-0 h-4 w-3 rounded-bl-lg border-b border-l transition-colors duration-300 ${
                at >= 0 && i <= at ? "border-accent/70" : "border-white/10"
              }`}
            />
            {i < clients.length - 1 && (
              <span className={`absolute bottom-0 left-0 top-4 w-px transition-colors duration-300 ${at > i ? "bg-accent/70" : "bg-white/10"}`} />
            )}
            <PrefetchLink
              href={c.href ?? clientHref(c)}
              onClick={(e) => e.stopPropagation()}
              className={`ml-4 flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] transition-colors duration-150 ${kids.length ? "pr-8" : ""} ${ROW} ${
                on ? (inner ? "font-medium text-foreground hover:bg-white/[0.04]" : "selected font-medium") : IDLE
              }`}
            >
              {Icon || c.icon ? (
                <span className="flex size-[18px] shrink-0 items-center justify-center">{createElement(c.icon ?? Icon!, { size: 15 })}</span>
              ) : (
                <ClientFace client={c} size={18} />
              )}
              <span className="truncate">{c.name}</span>
            </PrefetchLink>
            {kids.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setUnfolded((u) => ({ ...u, [c.id]: !shown }));
                }}
                aria-label={`${shown ? "Hide" : "Show"} what's under ${c.name}`}
                aria-expanded={shown}
                className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground"
              >
                <ChevronDown size={14} className={`transition-transform duration-200 ${shown ? "" : "-rotate-90"}`} />
              </button>
            )}
            {kids.length > 0 && (
              <div
                inert={!shown}
                className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
              >
                <div className="overflow-hidden">
                  {/* the line runs down from under this row's icon */}
                  <div className="ml-[30.5px] pt-1">
                    <ClientTree clients={kids} current={inner?.slug ?? null} pathname={pathname} depth={depth + 1} />
                  </div>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// a client's logo, or their initials when there's none
export function ClientFace({ client, size }: { client: { name: string; logo?: string | null }; size: number }) {
  return client.logo ? (
    // eslint-disable-next-line @next/next/no-img-element -- a small stored logo
    <img src={client.logo} alt="" className="photo shrink-0" style={{ width: size, height: size }} />
  ) : (
    <Avatar name={client.name} size={size} presence={false} />
  );
}

export function Sidebar({
  isOps = false,
  isFounder = false,
  seesTeamWork = false,
  showClients = true,
  departments = [],
  viewAsPeople = null,
  canSeeFinance = false,
  name,
  account = null,
  fullAccess,
  isEditor = false,
  contractsWaiting = 0,
  noticesWaiting = 0,
  theme = "dark",
  clients = [],
  logout,
  initialOpen,
  sides = ["ops"],
}: {
  isOps?: boolean;
  // a Founder: Home, and Performance (grading is theirs)
  isFounder?: boolean;
  // Team work: Level 1 and Admin & Technical
  seesTeamWork?: boolean;
  // the Clients item (not for Sales alone)
  showClients?: boolean;
  // whether the Board (Production's queues) is theirs to see
  // the departments they may open under Organization, each with its
  // sections and their portals
  departments?: { id: string; slug: string; name: string; children?: SidebarSpace[] }[];
  // everyone a Level 1 can view the app as (null for anyone else)
  viewAsPeople?: { id: string; name: string; level: string }[] | null;
  // their own name and sign-in email, to change (null while looking as someone else)
  // and whether they may connect Claude (Level 1, and Level 2 in Sales)
  account?: { id: string; name: string; email: string; claude: boolean } | null;
  // admin only: what clients owe and what the team is paid
  canSeeFinance?: boolean;
  name: string;
  // admin and the developer: the Integrations page
  fullAccess: boolean;
  // an editor's work is the Board's editing queue: no My tasks
  isEditor?: boolean;
  // contracts whose client has sent the form, waiting on ops
  contractsWaiting?: number;
  // notices they haven't seen yet, on Home
  noticesWaiting?: number;
  // how the app looks to them (the profile menu's Theme)
  theme?: Theme;
  // the current clients, under the Clients item
  clients?: SidebarClient[];
  logout: () => Promise<void>;
  // read server-side from a cookie (see layout.tsx) — the very first paint
  // already matches the saved preference, so there's nothing to correct
  // after mount and nothing to flicker
  initialOpen: boolean;
  // which parts of the app are theirs (Operations, Sales, or both)
  sides?: Side[];
}) {
  const pathname = usePathname();
  // click-only — no hover peek. Opens/closes only via the toggle button.
  const [railOpen, setOpen] = useState(initialOpen);
  // below lg: the drawer, shut until the menu button opens it; laid out open
  const small = useSyncExternalStore(onResize, () => window.matchMedia(SMALL).matches, () => false);
  const [drawer, setDrawer] = useState(false);
  const open = railOpen || small;
  const [profileOpen, setProfileOpen] = useState(false);
  const [viewAsOpen, setViewAsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [look, setLook] = useState<Theme>(theme);
  // the frame changes at once; saved for next time
  function pickTheme(t: Theme) {
    setLook(t);
    document.querySelector(".app-root")?.setAttribute("data-theme", t);
    saveTheme(t);
    setTheme(t);
  }
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  // Folding the rail: the list keeps clipping until its labels and the
  // clients tree have folded away (300ms). Collapsed, it stops clipping so
  // the hover labels can stick out past the rail, and switching that at
  // once let the still-tall list spill out of the panel mid-fold.
  const [folding, setFolding] = useState(false);
  const foldTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(foldTimer.current), []);

  function toggle() {
    // the drawer's logo and close button shut it; the desktop rail keeps its own setting
    if (small) return setDrawer(false);
    clearTimeout(foldTimer.current);
    if (railOpen) {
      setFolding(true);
      foldTimer.current = setTimeout(() => setFolding(false), 300);
    }
    setOpen((v) => {
      const next = !v;
      // a cookie, not localStorage — the server needs to read this on the
      // very next request to render the right state from the start
      // a preference cookie: kept only if they accepted all cookies
      if (readConsent() === "all") document.cookie = `${COOKIE_NAME}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
      return next;
    });
  }

  // the client you're on: its own page names it; a project's page says
  const activeClient = useActiveClient();
  const currentClient = pathname.match(CLIENTS_SECTION)?.[1] ?? (pathname.startsWith("/projects/") ? activeClient : null);

  // The Clients item unfolds its clients — by itself whenever you're in
  // the clients area, and by its chevron any time
  const inClients = CLIENTS_SECTION.test(pathname);
  const [clientsOpen, setClientsOpen] = useState(inClients);
  // Sales' pages unfolded or folded by hand, by address (until you go into
  // one again, which unfolds it as Clients does)
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    setDrawer(false);
    if (inClients) setClientsOpen(true);
    setUnfolded((u) => Object.fromEntries(Object.entries(u).filter(([href]) => pathname !== href && !pathname.startsWith(`${href}/`))));
  }
  // Operations never shows Sales; Sales shows its own pages
  const opsDepartments = departments.filter((d) => d.slug !== "sales");
  const salesPortals = departments.find((d) => d.slug === "sales")?.children ?? [];
  // the item that unfolds a tree beneath it
  const trees: Record<string, { items: TreeItem[]; current: string | null; open: boolean; setOpen: (f: (v: boolean) => boolean) => void; all: string; AllIcon: typeof Building2 }> = {
    "/clients": { items: clients, current: currentClient, open: clientsOpen, setOpen: setClientsOpen, all: "All clients", AllIcon: Building2 },
  };
  // a Sales page holding portals (Outreach: Podcast, Doctors; for Level
  // 1 under each person) unfolds them
  // the same way, by itself while you're inside it
  for (const p of salesPortals.filter((x) => x.children?.length)) {
    const inside = pathname === p.href || pathname.startsWith(`${p.href}/`);
    trees[p.href] = {
      items: p.children!.map(salesItem),
      current: p.children!.find((c) => pathname === c.href || pathname.startsWith(`${c.href}/`))?.slug ?? null,
      open: unfolded[p.href] ?? inside,
      setOpen: (f) => setUnfolded((u) => ({ ...u, [p.href]: f(u[p.href] ?? inside) })),
      all: p.name,
      AllIcon: Layers,
    };
  }

  // Team work is Level 1's and Admin & Technical's; Organization only with a department to open; Clients not for Sales alone
  const main = MAIN.filter((i) => (opsDepartments.some((d) => d.slug === "production") || i.href !== "/org/production") && (seesTeamWork || i.href !== "/team-work") && (showClients || i.href !== "/clients"));
  // Sales (Abhishek, 3 Nov 2026): its dashboard, each of its pages (Leads,
  // Outreach), Email; for Sales alone, My tasks with them
  const salesGroup = {
    label: "Sales",
    items: [
      // Sales alone: their notices are on it, so their count is too
      { href: SALES_HOME, label: "Sales", hint: "Leads, outreach and email at a glance", Icon: TrendingUp, exact: true, count: sides.includes("ops") ? 0 : noticesWaiting },
      ...salesPortals.map((p) => ({ href: p.href, label: p.name, hint: undefined, Icon: portalMark(p.name, p.children?.length ? Layers : LayoutGrid) })),
      // the mail tracker's dashboard: sent, opens, replies, clicks, PDFs
      { href: "/email", label: "Email", hint: "Sent, opens, replies and clicks", Icon: Mail },
      ...(sides.includes("ops") ? [] : [{ href: "/my-tasks", label: "My tasks", hint: "Everything assigned to you", Icon: ListChecks }]),
    ],
  };
  const opsGroups = [
    // an editor sees their own numbers, read-only (the page takes them there)
    {
      label: "Main",
      // everyone's Home first: what they may see, at a glance
      items: [
        { href: "/home", label: "Home", hint: "Your work and notices, at a glance", Icon: House, count: noticesWaiting },
        ...(isEditor
          ? [...main.filter((i) => i.href !== "/my-tasks"), { href: "/performance", label: "My performance", hint: "Your grade, feedback and what to work on", Icon: Gauge }]
          : main),
      ],
    },
    {
      label: "Manage",
      items: isOps
        ? [
            // Calendar (/calendar) is off the sidebar for now (Abhishek, 3 Nov 2026)
            // every client's YouTube and Instagram views in one place: Level 1's
            ...(isFounder ? [{ href: "/analytics", label: "Analytics", hint: "Performance across every client", Icon: ChartColumn }] : []),
          ]
        : [],
    },
    // Running the company rather than the work: people, how they're doing,
    // money, and client agreements
    {
      label: "Admin",
      items: isOps
        ? [
            // everyone's record, and their departments and roles: Level 1 only
            ...(isFounder ? [{ href: "/team", label: "Employees", hint: "Everyone's record and current work", Icon: UsersRound }] : []),
            // how each editor and designer is doing: a Founder's to grade
            ...(isFounder ? [{ href: "/performance", label: "Performance", hint: "Grades, feedback and issues", Icon: Gauge }] : []),
            ...(canSeeFinance ? [{ href: "/finance", label: "Finance", hint: "Client payments and team pay", Icon: Wallet }] : []),
            // client contracts, from the form to the signed copy: Level 1's
            ...(isFounder ? [{ href: "/contracts", label: "Contracts", hint: "Client agreements and e-signatures", Icon: FileSignature, count: contractsWaiting }] : []),
          ]
        : [],
    },
  ];
  // Operations' groups, Sales' after Main; Level 1 and the developer see both
  // in one sidebar, Sales alone only Sales
  const groups = sides.includes("ops") ? [opsGroups[0], ...(sides.includes("sales") ? [salesGroup] : []), ...opsGroups.slice(1)] : [salesGroup];

  return (
    <>
    {/* sticky, not just a flex sibling — stays put if anything ever makes the
        page itself taller than the viewport, instead of scrolling away */}
    <nav
      // collapsed: clicking anywhere on the rail opens it, not just the
      // logo — the button below stops its own click from bubbling here so
      // it doesn't get toggled twice
      onClick={() => !open && toggle()}
      // the drawer folds away the moment a page in it is picked
      onClickCapture={(e) => small && (e.target as Element).closest("a") && setDrawer(false)}
      // shut, the drawer is off-screen: nothing in it to tab to
      inert={small && !drawer}
      // items-start: a flex column's children default to *stretching* to
      // the container's full cross-axis width. Every row below has its own
      // explicit w-full while open, so this didn't matter then — but while
      // collapsed, nothing set a width, so each row silently stretched to
      // the rail's own inner width (~35px) anyway. The icon slot inside is
      // a fixed 36px box, left-aligned in that wider row, so the leftover
      // few px of stretched width landed entirely on the right of the
      // icon — the actual source of the icons reading as off-center; not
      // the icon glyphs themselves, which were already centered in their
      // own slot the whole time.
      // z-30: sticky makes this its own stacking context, so without a
      // z-index the clients panel (also sticky, and later in the page)
      // would paint over the hover labels that stick out past this rail
      // floats: a stroked panel inset from the window's edges, the page's
      // own background showing round it (after the Hynex reference)
      className={`sticky top-0 z-30 h-screen shrink-0 py-3 pl-3 transition-[width,translate] duration-200 ease-in-out max-lg:h-dvh ${
        // collapsed: exactly one row wide inside the panel (its padding
        // and stroke, the row's 36-unit slot and 1px border each side), so
        // every icon sits dead centre. In spacing units rather than px —
        // the root font size is 87.5%, so a unit isn't the usual 4px
        open ? "w-64" : "w-[calc(var(--spacing)*17+4px)]"
      } ${
        // a phone or tablet: a drawer over the page, never a rail beside it
        // (21 Nov 2026: "other devices screen friendly"), off-screen while shut
        drawer ? "max-lg:fixed max-lg:left-0 max-lg:z-50" : "max-lg:fixed max-lg:left-0 max-lg:z-50 max-lg:w-64 max-lg:-translate-x-[110%]"
      }`}
    >
      <div className="panel sidebar-panel flex h-full flex-col items-start gap-1 rounded-3xl p-2.5">
      {/* The logo button is always mounted at the same fixed position —
          never swapped for a different element — which is what actually
          fixed the earlier "logo jumps on collapse" bug: open and
          collapsed used to be two completely different DOM subtrees, so
          React unmounted one and mounted the other on every click, and the
          incoming one measured its centering against whatever width the
          nav happened to be at that instant. The dedicated close button
          uses the exact same trick as a fading nav label (max-width +
          opacity, never conditionally rendered) instead of being swapped
          in/out, so re-adding it here can't reintroduce that jump. */}
      {/* w-full: nav no longer stretches its children by default (see the
          items-start comment above), and this row's ml-auto close button
          needs real width to push against */}
      <div className="mb-2 flex h-9 w-full items-center gap-2">
        <button
          onClick={(e) => {
            e.stopPropagation(); // the rail itself also opens on click — don't double-toggle
            toggle();
          }}
          // hover-crossfade only matters (and only shows a tooltip) while
          // collapsed — that's the ONLY control at 64px. Once the dedicated
          // button to the right exists, the logo goes back to being a
          // plain, non-interactive-looking logo — two things swapping to
          // the same "close sidebar" icon on hover was the actual complaint
          aria-label={open ? undefined : "Open sidebar"}
          className={`group/tip relative ml-px flex h-9 w-9 shrink-0 items-center justify-center rounded-md ${open ? "" : "group hover:bg-white/[0.05]"}`}
        >
          <Image
            src="/logo.png"
            alt="Easeus"
            width={21}
            height={21}
            className={`h-[21px] w-[21px] object-contain transition-opacity duration-150 ${open ? "" : "group-hover:opacity-0"}`}
            priority
          />
          {!open && (
            <PanelLeft size={18} className="absolute text-muted opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
          )}
          <Tip show={!open} label="Open sidebar" />
        </button>
        <FadeLabel open={open}>
          <span className="text-sm font-semibold">Easeus HQ</span>
        </FadeLabel>
        {/* dedicated close button, adjacent to the logo — fades away (not
            unmounts) once collapsed, same as a nav label does. Same h-9/18
            sizing as every other icon on the rail — this was rendering
            visibly smaller (h-8, size 16) before. */}
        <span
          className={`ml-auto overflow-hidden transition-[max-width,opacity] duration-200 ease-in-out ${
            open ? "max-w-9 opacity-100" : "max-w-0 opacity-0"
          }`}
        >
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggle();
            }}
            title="Close sidebar"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/[0.05]"
          >
            <PanelLeft size={18} />
          </button>
        </span>
      </div>

      <div className={`flex min-h-0 w-full flex-1 flex-col items-start gap-1 ${open ? "overflow-y-auto" : folding ? "overflow-hidden" : ""}`}>
      {groups.filter((g) => g.items.length).map((g) => (
        <div key={g.label} className="flex w-full flex-col items-start gap-1">
          {/* the group's name, folding away with the rail rather than
              leaving an empty line where it was */}
          <p
            className={`overflow-hidden whitespace-nowrap px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-muted/60 transition-[max-height,opacity,padding] duration-200 ease-in-out ${
              open ? "max-h-8 pb-1 pt-3 opacity-100" : "max-h-0 py-0 opacity-0"
            }`}
          >
            {g.label}
          </p>
          {g.items.map((item) => {
        // Clients (and Organization) is lit on its own page; further in, the tree says which
        const tree = trees[item.href];
        const isClients = !!tree;
        const active = isClients || ("exact" in item && item.exact) ? pathname === item.href : isActive(item.href, pathname);
        // what's waiting behind this item: notices, contracts to finish
        const count = "count" in item ? (item.count ?? 0) : 0;
        const waiting = item.href === "/home" || item.href === SALES_HOME ? `${count} new ${count === 1 ? "notice" : "notices"}` : `${count} waiting on you`;
        const row = (
          <PrefetchLink
            key={item.href}
            href={item.href}
            onClick={(e) => e.stopPropagation()} // don't also open the rail — this click already has its own job
            // w-full only while open — collapsed, this row sizes to its
            // 36px icon slot. gap-2/gap-0 are two real values of the same
            // property, so the gap animates with the label (see the shared
            // `a, button` transition rule in globals.css)
            className={`group/tip relative flex items-center rounded-xl text-sm transition-colors duration-150 ${ROW} ${open ? "w-full gap-2" : "gap-0"} ${
              active ? "selected" : IDLE
            } ${isClients && open ? "pr-8" : ""}`}
          >
            {/* fixed-size slot, same position whether collapsed or open */}
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center">
              <item.Icon size={18} className={active ? "icon-glow" : ""} />
              {/* the count rides the icon itself, so it's visible
                  collapsed (where there's no label to put it beside) too */}
              {count > 0 && !open && (
                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[11px] leading-none font-semibold text-white tabular-nums ring-2 ring-surface">
                  {count > 9 ? "9+" : count}
                </span>
              )}
            </span>
            <FadeLabel open={open}>{item.label}</FadeLabel>
            {count > 0 && open && (
              <span
                className="ml-auto mr-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent/20 px-1 text-xs font-medium text-accent"
              >
                {count > 9 ? "9+" : count}
              </span>
            )}
            <Tip
              show={!open && !isClients}
              label={item.label}
              hint={count > 0 ? waiting : item.hint}
            />
          </PrefetchLink>
          );
          if (!tree) return row;
          return (
            <div key={item.href} className="group/fly relative w-full">
              {row}
              {/* open: a chevron unfolds the clients beneath */}
              {open && tree.items.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    tree.setOpen((v) => !v);
                  }}
                  aria-label={`${tree.open ? "Hide" : "Show"} ${item.label.toLowerCase()}`}
                  aria-expanded={tree.open}
                  className="absolute right-1.5 top-2 flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground"
                >
                  <ChevronDown size={15} className={`transition-transform duration-200 ${tree.open ? "" : "-rotate-90"}`} />
                </button>
              )}
              {/* always mounted, so folding the rail folds it too rather than snapping it away */}
              <div
                inert={!open || !tree.open}
                className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open && tree.open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
              >
                <div className="overflow-hidden">
                  <div className="ml-[18px] pb-1 pt-1">
                    <ClientTree clients={tree.items} current={tree.current} pathname={pathname} />
                  </div>
                </div>
              </div>
              {/* collapsed: hovering the icon shows them in a card beside it */}
              {!open && tree.items.length > 0 && (
                <div className="pointer-events-none absolute left-full top-0 z-40 -translate-x-1 pl-4 opacity-0 transition-[opacity,translate] duration-200 ease-out group-hover/fly:pointer-events-auto group-hover/fly:translate-x-0 group-hover/fly:opacity-100">
                  <div onClick={(e) => e.stopPropagation()} className="panel float-panel w-60 rounded-2xl p-2">
                    <PrefetchLink
                      href={item.href}
                      className="mb-1 flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-foreground hover:bg-white/[0.05]"
                    >
                      <tree.AllIcon size={15} /> {tree.all}
                    </PrefetchLink>
                    <div className="ml-[13px]">
                      <ClientTree clients={tree.items} current={tree.current} pathname={pathname} />
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
          })}
        </div>
      ))}
      </div>

      {/* Team moved out to a floating trigger below (see after </nav>) —
          pinned to the viewport, not this rail, per feedback. Just the
          profile row pinned at the bottom now. */}
      <div className="flex w-full flex-col items-start gap-3 pt-2">
        <div ref={profileRef} className="relative w-full">
        {profileOpen && (
          <div
            onClick={(e) => e.stopPropagation()} // none of this should reach the rail's own click-to-open handler
            className="pop-in panel-accent absolute bottom-full left-0 mb-1 w-60 rounded-2xl p-1"
          >
            <p className="truncate px-2.5 pt-2 pb-2 text-sm font-medium">{name}</p>
            {/* their own photo, name, sign-in email and password */}
            {account && (
              <button
                type="button"
                onClick={() => {
                  setProfileOpen(false);
                  setDrawer(false);
                  setAccountOpen(true);
                }}
                className="menu-item px-2.5 py-2 text-sm"
              >
                <UserCog size={15} />
                Account
              </button>
            )}
            {/* how the app looks to them: one row, Mist on or off */}
            <button type="button" role="switch" aria-checked={look === "mist"} onClick={() => pickTheme(look === "mist" ? "dark" : "mist")} className="menu-item px-2.5 py-2 text-sm">
              <CloudFog size={15} />
              Mist theme
              <span className={`ml-auto flex h-4 w-7 items-center rounded-full p-0.5 transition-colors duration-200 ${look === "mist" ? "bg-accent" : "bg-white/15"}`}>
                <span className={`size-3 rounded-full bg-white transition-transform duration-200 ${look === "mist" ? "translate-x-3" : ""}`} />
              </span>
            </button>
            {/* Level 1: the app as someone else sees it */}
            {viewAsPeople && (
              <>
                <button type="button" aria-expanded={viewAsOpen} onClick={() => setViewAsOpen((v) => !v)} className="menu-item px-2.5 py-2 text-sm">
                  <Eye size={15} />
                  View as
                  <ChevronDown size={14} className={`ml-auto text-muted transition-transform duration-200 ${viewAsOpen ? "rotate-180" : ""}`} />
                </button>
                <Reveal open={viewAsOpen}>
                  <div className="mx-1 mb-1 max-h-56 overflow-y-auto rounded-xl bg-white/[0.03] p-1">
                    {viewAsPeople.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={async () => {
                          await viewAs(p.id);
                          // a full load: nothing cached from your own view carries over
                          window.location.assign("/home"); // eslint-disable-line @next/next/no-location-assign-relative-destination -- a full load on purpose
                        }}
                        className="menu-item justify-between px-2.5 py-1.5 text-sm"
                      >
                        <span className="truncate">{p.name}</span>
                        <span className="shrink-0 text-xs text-muted">{p.level}</span>
                      </button>
                    ))}
                  </div>
                </Reveal>
              </>
            )}
            {/* admin-only: what the app is joined up to outside itself */}
            {fullAccess && (
              <PrefetchLink
                href="/integrations"
                onClick={() => setProfileOpen(false)}
                className="menu-item px-2.5 py-2 text-sm"
              >
                <Plug size={15} />
                Integrations
              </PrefetchLink>
            )}
            <form action={logout}>
              <button
                type="submit"
                className="menu-item px-2.5 py-2 text-sm"
              >
                <LogOut size={15} />
                Sign out
              </button>
            </form>
          </div>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation(); // don't also open the rail — this click already has its own job
            setProfileOpen((v) => !v);
          }}
          aria-haspopup="menu"
          aria-expanded={profileOpen}
          // same fixed layout (and the same animated gap-2/gap-0 — see
          // the nav rows' own comment above) as the nav rows: the avatar
          // never moves, and now neither does the name label mid-collapse
          className={`group/tip relative flex items-center rounded-xl text-left hover:bg-white/[0.04] ${ROW} ${open ? "w-full gap-2" : "gap-0"}`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center">
            <Avatar name={name} size={26} presence={false} />
          </span>
          <FadeLabel open={open}>
            <span className="text-sm">{name}</span>
          </FadeLabel>
          {/* says there's a menu here: it opens upward, and the arrow turns
              as it does; fades with the name when the rail folds */}
          <span
            className={`ml-auto flex shrink-0 overflow-hidden text-muted transition-[max-width,margin,opacity] duration-200 ease-in-out group-hover/tip:text-foreground ${
              open ? "mr-2 max-w-5 opacity-100" : "mr-0 max-w-0 opacity-0"
            }`}
          >
            <ChevronUp size={15} className={`transition-transform duration-200 ${profileOpen ? "rotate-180" : ""}`} />
          </span>
          <Tip show={!open && !profileOpen} label={name} hint="Your photo, account and sign-out" />
        </button>
        </div>
      </div>
      </div>
    </nav>
    {account && <AccountDialog open={accountOpen} onClose={() => setAccountOpen(false)} account={account} />}
    {/* a phone or tablet: the page dims behind the open drawer (and over
        Nyra's button), and a tap on it folds the drawer away; folded, a round
        button at the bottom left opens it */}
    <div
      aria-hidden
      onClick={() => setDrawer(false)}
      className={`fixed inset-0 z-[45] bg-black/50 transition-opacity duration-200 lg:hidden ${drawer ? "opacity-100" : "pointer-events-none opacity-0"}`}
    />
    <button
      type="button"
      aria-label="Open the menu"
      aria-expanded={drawer}
      onClick={() => setDrawer(true)}
      className={`panel float-panel fixed bottom-4 left-4 z-40 flex size-11 items-center justify-center rounded-full text-foreground transition-opacity duration-200 lg:hidden ${drawer ? "pointer-events-none opacity-0" : "opacity-100"}`}
    >
      <Menu size={18} />
    </button>

    </>
  );
}
