"use client";

import { useRouter } from "next/navigation";
import { CalendarDays, Check } from "lucide-react";
import { calendarConsentUrl, myCalendarConsentUrl } from "@/lib/driveClient";
import { disconnectMyCalendar } from "../home/actions";
import { disconnectCalendar } from "./actions";

// easeus.media@gmail.com's calendar: its meetings show on Home, and a
// meeting made there goes into it with a Meet link and invites. Under it,
// the person's own calendar (Ashmit, 2 Dec 2026), as everyone connects
// theirs from the Calendar card on Home: their own meetings, on their Home only.
export function CalendarIntegration({ account, clientId, mine }: { account: string | null; clientId: string; mine: string | null }) {
  const router = useRouter();
  return (
    <section className="mb-4 flex break-inside-avoid flex-col gap-3 panel rounded-2xl p-5">
      <div className="flex items-center justify-between gap-2.5 max-sm:flex-col max-sm:items-start">
        <div className="flex items-center gap-2.5 max-sm:flex-wrap">
          <CalendarDays size={18} className="text-muted" />
          <h2 className="text-base font-medium">Meetings (Google Calendar)</h2>
          {account !== null && (
            <span className="flex items-center gap-1 rounded-full bg-emerald-400/15 px-2 py-0.5 text-xs text-emerald-300">
              <Check size={11} /> {account || "Connected"}
            </span>
          )}
        </div>
        {account !== null ? (
          <button
            type="button"
            onClick={async () => {
              await disconnectCalendar();
              router.refresh();
            }}
            className="btn btn-xs btn-ghost"
          >
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            disabled={!clientId}
            onClick={() => (window.location.href = calendarConsentUrl(clientId, window.location.origin))}
            className="btn btn-sm btn-glow disabled:opacity-50"
          >
            Connect easeus.media@gmail.com
          </button>
        )}
      </div>
      <p className="text-sm text-muted">
        Its meetings show on Home, and a meeting made there is added to it with a Google Meet link and an invite to everyone on it. Only events, never the calendar&apos;s settings.
        {!clientId && " Set up the Google app under Google Drive first."}
      </p>
      <div className="flex items-center justify-between gap-2.5 border-t border-white/[0.06] pt-3 max-sm:flex-col max-sm:items-start">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            Your own calendar
            {mine !== null && (
              <span className="flex items-center gap-1 rounded-full bg-emerald-400/15 px-2 py-0.5 text-xs font-normal text-emerald-300">
                <Check size={11} /> {mine || "Connected"}
              </span>
            )}
          </p>
          <p className="text-xs text-muted">Your meetings on your Home, beside the company&apos;s. Read only, and no one else sees them. Everyone connects theirs from the Calendar card on their Home.</p>
        </div>
        {mine !== null ? (
          <button
            type="button"
            onClick={async () => {
              await disconnectMyCalendar();
              router.refresh();
            }}
            className="btn btn-xs btn-ghost shrink-0"
          >
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            disabled={!clientId}
            onClick={() => (window.location.href = myCalendarConsentUrl(clientId, window.location.origin))}
            className="btn btn-sm btn-glow shrink-0 disabled:opacity-50"
          >
            Connect my calendar
          </button>
        )}
      </div>
    </section>
  );
}
