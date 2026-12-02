"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, Check } from "lucide-react";
import { calendarConsentUrl } from "@/lib/driveClient";
import { disconnectMyCalendar } from "../home/actions";
import { addOwnCalendar, disconnectCalendar, removeOwnCalendar, saveCalendarApp } from "./actions";
import { Dropdown } from "../Dropdown";

// easeus.media@gmail.com's calendar: its meetings show on Home, and a
// meeting made there goes into it with a Meet link and invites. Under it,
// the person's own calendar (Ashmit, 2 Dec 2026), as everyone connects
// theirs from the Calendar card on Home: their own meetings, on their Home only.
// calendarApp: whether the Google app for everyone's own calendar is saved
// (lib/googleCalendar MY_CALENDAR_APP); until it is, the form for it.
// own: someone's own calendar on their Home, added here by an admin
// (lib/googleCalendar sharedCalendar); only them, everyone else sees the company's.
export function CalendarIntegration({
  account,
  clientId,
  mine,
  calendarApp,
  own,
  people,
}: {
  account: string | null;
  clientId: string;
  mine: string | null;
  calendarApp: boolean;
  own: { id: string; name: string; email: string }[];
  people: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [who, setWho] = useState("");
  const [email, setEmail] = useState("");
  const [ownBusy, setOwnBusy] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  async function addOwn() {
    setOwnBusy(true);
    setOwnError(null);
    const res = await addOwnCalendar(who, email);
    setOwnBusy(false);
    if (res.error) return setOwnError(res.error);
    setWho("");
    setEmail("");
    router.refresh();
  }
  const [app, setApp] = useState({ id: "", secret: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function saveApp() {
    setBusy(true);
    setError(null);
    const res = await saveCalendarApp(app.id, app.secret);
    setBusy(false);
    if (res.error) return setError(res.error);
    router.refresh();
  }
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
          <p className="text-xs text-muted">Your meetings on your Home, beside the company&apos;s. Read only, and no one else sees them.</p>
        </div>
        {mine !== null && (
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
        )}
      </div>
      {account !== null && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <p className="text-sm font-medium">Own calendars on Home</p>
          <p className="text-xs text-muted">Share their Google Calendar with {account || "the company account"} first, with See all event details.</p>
          {own.map((o) => (
            <div key={o.id} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">
                {o.name} <span className="text-muted">· {o.email}</span>
              </span>
              <button
                type="button"
                onClick={async () => {
                  await removeOwnCalendar(o.id);
                  router.refresh();
                }}
                className="btn btn-xs btn-ghost shrink-0"
              >
                Remove
              </button>
            </div>
          ))}
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
            <Dropdown value={who} onChange={setWho} placeholder="Who" options={people.filter((p) => !own.some((o) => o.id === p.id)).map((p) => ({ value: p.id, label: p.name }))} />
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their calendar's email" className={field} />
            <button type="button" onClick={addOwn} disabled={ownBusy || !who || !email} className="btn btn-sm btn-glow disabled:opacity-60">
              {ownBusy ? "Adding…" : "Add"}
            </button>
          </div>
          {ownError && <p className="fade-in text-xs text-red-300">{ownError}</p>}
        </div>
      )}
      {!calendarApp && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <p className="text-sm font-medium">Google app for everyone&apos;s own calendar</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input value={app.id} onChange={(e) => setApp((a) => ({ ...a, id: e.target.value }))} placeholder="Client ID" className={field} />
            <input value={app.secret} onChange={(e) => setApp((a) => ({ ...a, secret: e.target.value }))} placeholder="Client secret" className={field} />
          </div>
          {error && <p className="fade-in text-xs text-red-300">{error}</p>}
          <button type="button" onClick={saveApp} disabled={busy} className="btn btn-sm btn-glow w-fit disabled:opacity-60">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </section>
  );
}

const field = "w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground";
