"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { chip } from "../../chip";
import { findLeadsWithAI } from "./actions";

const OFFLINE = "That didn't go through. Check your connection and try again.";

// A search box's Ask AI (Abhishek, 28 Nov 2026): offered once the search
// finds nothing, by the button or Enter; the leads it picks are what the
// board shows for that search until it changes (findLeadsWithAI).
export function useAskAI() {
  const [found, setFound] = useState<{ key: string; ids: string[] } | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const keyOf = (boardId: string, query: string) => `${boardId}\n${query.trim()}`;
  async function ask(boardId: string, query: string) {
    const key = keyOf(boardId, query);
    if (!query.trim() || busy) return;
    setBusy(true);
    setFailed(null);
    const res = await findLeadsWithAI(boardId, query).catch(() => ({ error: OFFLINE, ids: undefined }));
    setBusy(false);
    if (res.error) return setFailed({ key, text: res.error });
    setFound({ key, ids: res.ids ?? [] });
  }
  return {
    ask,
    busy,
    // the leads it picked for this search, best first; null when not asked
    idsFor: (boardId: string, query: string) => (found?.key === keyOf(boardId, query) ? found.ids : null),
    errorFor: (boardId: string, query: string) => (failed?.key === keyOf(boardId, query) ? failed.text : null),
  };
}

export function AskAIButton({ on, busy, error, onClick }: { on: boolean; busy: boolean; error: string | null; onClick: () => void }) {
  return (
    <>
      <button type="button" onClick={onClick} disabled={busy} aria-pressed={on} className={`fade-in ${chip(on)} disabled:opacity-60`}>
        <Sparkles size={13} className="text-accent" /> {busy ? "Asking AI…" : "Ask AI"}
      </button>
      {error && <span className="fade-in text-xs text-red-300">{error}</span>}
    </>
  );
}
