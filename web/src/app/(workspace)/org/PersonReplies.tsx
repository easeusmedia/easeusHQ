"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "../TaskCard";
import { tracksOutreach, type FieldData, type LeadData, type StageData } from "@/lib/space";
import { LeadCard } from "./space/LeadCard";
import { useLiveEmail } from "../liveMail";
import { COLUMN, QUIET_ROW, StageHead, STAGE_ROW } from "./ReachOuts";

// a lead's own board, for its card
export type ReplyBoard = { fields: FieldData[]; stages: Pick<StageData, "id" | "name" | "color">[] };
export type ReplyPerson = {
  // null: what's still to assign
  id: string | null;
  name: string;
  // each step with leads on it, latest there first; href: the board it opens on
  columns: { stage: StageData; count: number; leads: { lead: LeadData; boardId: string; href: string }[] }[];
};

const SHOWN = 5;

// Level 1's Sales home (Abhishek, 1 Dec 2026): each person's replies,
// audits and follow-ups up to the call, from all their boards, in the
// boards' own look. A card opens its lead on that person's portal.
export function PersonReplies({ people, boards }: { people: ReplyPerson[]; boards: Record<string, ReplyBoard> }) {
  const router = useRouter();
  const [open, setOpen] = useState<Set<string>>(new Set());
  // email opens as they come in (liveMail)
  const live = useLiveEmail();
  return people.map((p) => {
    const total = p.columns.reduce((n, c) => n + c.count, 0);
    return (
      <section key={p.id || "none"} aria-label={`${p.name}'s replies`} className="min-w-0 rounded-2xl border border-white/[0.07] bg-foreground/[0.02]">
        <h2 className="flex items-center gap-2 px-4 py-3 text-sm font-medium">
          {p.id && <Avatar name={p.name} size={20} presence={false} />}
          {p.name}
          <span className="text-muted/50">/</span>
          <span className="text-muted">Replies and follow-ups</span>
          <span className="rounded-full bg-white/[0.06] px-2 py-px text-xs font-normal text-muted tabular-nums">{total}</span>
        </h2>
        <div className="border-t border-white/[0.06]">
          {total === 0 ? (
            <p className="px-4 py-4 text-sm text-muted">No replies yet.</p>
          ) : (
            <div className={STAGE_ROW}>
              <div className="flex w-max items-start gap-3">
                {p.columns.map((c) => {
                  const key = `${p.id}:${c.stage.id}`;
                  const shown = open.has(key) ? c.leads : c.leads.slice(0, SHOWN);
                  return (
                    <div key={c.stage.id} className={`${COLUMN} flex flex-col gap-2`}>
                      <StageHead stage={c.stage} count={c.count} />
                      {shown.map(({ lead, boardId, href }) => (
                        <LeadCard
                          key={lead.id}
                          lead={live(lead)}
                          board={{ ...boards[boardId], messages: [] }}
                          onOpen={(id) => router.push(`${href}&lead=${id}`)}
                          tracks={tracksOutreach(boards[boardId].stages, lead)}
                        />
                      ))}
                      {shown.length < c.count && (
                        <button type="button" onClick={() => setOpen((o) => new Set(o).add(key))} className={QUIET_ROW}>
                          Show more
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  });
}
