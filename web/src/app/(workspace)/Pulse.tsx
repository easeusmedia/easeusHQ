"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { emitPulse, type PulseData } from "./pulseStore";
import { fromOutside, showsChange } from "./liveScope";
import { showsMailLive, takeMailPatches } from "./liveMail";

// Keeps an open tab current.
//
// Live: every write to a table the pages show sends a "changed" signal over
// Supabase Realtime (scripts/realtime.ts), and the page refreshes a moment
// after hearing one, if it shows that table (liveScope): a change made
// anywhere shows everywhere it matters within about a second. An email's
// opens come with the signal and go straight onto the page (liveMail). A burst (a Notion sync) refreshes at most once every so often,
// and a tab that isn't being looked at catches up when it's looked at.
//
// Behind that, every so often (only while visible, and on coming back to
// it) it asks /api/pulse whether anything changed: the backstop while the live
// line is down (only then does it reload for it), and what marks you active and feeds the delivery chime and
// client messages. With no live line it's all there is, so it asks more
// often. A tab nobody has touched for a few minutes stops asking and stops
// refreshing (each reads the database), and catches up the moment someone
// moves or types.
// no mouse, keys, touch or scrolling for this long: the tab is left alone
const IDLE_MS = 3 * 60 * 1000;
// emails opened and replies coming in: one reload for all of them within this
const OUTSIDE_MS = 30_000;
const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

export function Pulse({ live }: { live?: { url: string; key: string } | null }) {
  const router = useRouter();
  // read when a signal comes, so moving between pages keeps the one line
  const pathname = usePathname();
  const path = useRef(pathname);
  useEffect(() => {
    path.current = pathname;
  }, [pathname]);
  const intervalMs = live ? 30_000 : 15_000;
  const url = live?.url;
  const key = live?.key;
  useEffect(() => {
    let seen: string | null = null;
    let busy = false;
    // the live line already refreshed for this change: the pulse only
    // catches its own version up, rather than refreshing a second time
    let refreshedLive = false;
    // a change heard while the tab was hidden
    let stale = false;
    let pending: ReturnType<typeof setTimeout> | null = null;
    let outside: ReturnType<typeof setTimeout> | null = null;
    let catchUp: ReturnType<typeof setTimeout> | null = null;
    let lastInput = Date.now();
    const idle = () => Date.now() - lastInput > IDLE_MS;
    // the live line connected: it carries the changes, the pulse only the rest
    let liveUp = false;

    async function tick() {
      if (document.visibilityState !== "visible" || busy || idle()) return;
      busy = true;
      try {
        const res = await fetch("/api/pulse", { cache: "no-store" });
        if (res.status === 401) return router.refresh(); // signed out: the page sends you to sign in
        if (!res.ok) return;
        const data: PulseData = await res.json();
        if (seen !== null && data.v !== seen && !refreshedLive && !liveUp) router.refresh();
        refreshedLive = false;
        seen = data.v;
        emitPulse(data);
      } catch {
        // offline for a moment: the next tick tries again
      } finally {
        busy = false;
      }
    }

    function refreshNow() {
      pending = null;
      if (outside) clearTimeout(outside);
      outside = null;
      // hidden, or nobody at it: catch up when someone's back, not now
      // (each refresh reads the page's data again)
      if (document.visibilityState !== "visible" || idle()) {
        stale = true;
        return;
      }
      refreshedLive = true;
      router.refresh();
      if (catchUp) clearTimeout(catchUp);
      catchUp = setTimeout(tick, 1500);
    }

    function onVisible() {
      // coming back to the tab is someone at it
      if (document.visibilityState === "visible") lastInput = Date.now();
      if (document.visibilityState === "visible" && stale) {
        stale = false;
        refreshNow();
      } else tick();
    }

    function onInput() {
      const wasIdle = idle();
      lastInput = Date.now();
      if (!wasIdle) return;
      if (stale) {
        stale = false;
        refreshNow();
      } else tick();
    }
    tick();
    const id = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", onVisible);
    for (const e of INPUT_EVENTS) window.addEventListener(e, onInput, { passive: true });

    // the live line, loaded only once the page is up
    let stop: (() => void) | undefined;
    let gone = false;
    if (url && key) {
      import("@supabase/realtime-js").then(({ RealtimeClient }) => {
        if (gone) return;
        const client = new RealtimeClient(`${url}/realtime/v1`, { params: { apikey: key } });
        const channel = client
          .channel("hq-changes")
          .on("broadcast", { event: "changed" }, (msg: { payload?: { table?: string; mails?: unknown } }) => {
            const table = msg.payload?.table;
            // an email's opens changing: straight onto the cards (liveMail),
            // a reload only on a page that shows them otherwise
            if (msg.payload?.mails) {
              takeMailPatches(msg.payload.mails);
              if (showsMailLive()) return;
            }
            if (!showsChange(path.current, table)) return;
            if (fromOutside(table)) outside ??= setTimeout(refreshNow, OUTSIDE_MS);
            else pending ??= setTimeout(refreshNow, 250);
          })
          .subscribe((status: string) => {
            liveUp = status === "SUBSCRIBED";
          });
        stop = () => {
          client.removeChannel(channel);
          client.disconnect();
        };
      });
    }

    return () => {
      gone = true;
      clearInterval(id);
      if (pending) clearTimeout(pending);
      if (outside) clearTimeout(outside);
      if (catchUp) clearTimeout(catchUp);
      document.removeEventListener("visibilitychange", onVisible);
      for (const e of INPUT_EVENTS) window.removeEventListener(e, onInput);
      stop?.();
    };
  }, [router, intervalMs, url, key]);
  return null;
}
