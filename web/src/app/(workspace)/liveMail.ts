"use client";

import { useCallback, useSyncExternalStore } from "react";
import { liveEmail, type MailPatch } from "@/lib/space";

// Email opens, live (Abhishek, 4 Dec 2026: "why can't we just update it
// live?"). A client opening a tracked email used to reload every open Sales
// page, each reload the server's time. Now the live line carries the email's
// new opens (scripts/realtime.ts) and Pulse hands them here: the cards,
// numbers and lead window showing them change on the spot, with nothing asked
// of the server. A page that shows them some other way (the Email page)
// still reloads, as before.

let patches: ReadonlyMap<string, MailPatch> = new Map();
const listeners = new Set<() => void>();

export function takeMailPatches(list: unknown) {
  if (!Array.isArray(list)) return;
  const next = new Map(patches);
  for (const p of list as MailPatch[]) {
    if (typeof p?.k !== "string" || typeof p.opens !== "number" || typeof p.at !== "number") continue;
    // the newest for each email
    if ((next.get(p.k)?.at ?? -1) <= p.at) next.set(p.k, { k: p.k, opens: p.opens, bounced: !!p.bounced, at: p.at });
  }
  patches = next;
  for (const fn of listeners) fn();
}

// a page on screen takes them live: no reload needed for them
export const showsMailLive = () => listeners.size > 0;

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const current = () => patches;

// A lead with its email's latest opens; the same lead when nothing changed
export function useLiveEmail() {
  const now = useSyncExternalStore(subscribe, current, current);
  return useCallback(<L extends Parameters<typeof liveEmail>[0]>(lead: L) => liveEmail(lead, now), [now]);
}
