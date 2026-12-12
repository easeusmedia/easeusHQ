"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Mail, Reply } from "lucide-react";
import { leadPeople, PLATFORM_NAME, REPLY_PLATFORMS, type Contact, type FieldData, type ReplyInput } from "@/lib/space";
import { InstagramIcon, LinkedinIcon } from "../../PlatformIcon";
import { closeOnBackdrop } from "../../dialog";

const ICON: Record<(typeof REPLY_PLATFORMS)[number], React.ReactNode> = {
  email: <Mail size={13} />,
  instagram: <InstagramIcon size={13} />,
  linkedin: <LinkedinIcon size={13} />,
};
const SOMEONE_ELSE = "__else";

// Asked as a lead moves into Replied (Ashmit, 12 Dec 2026: "there is no way
// to tell me who replied"): who wrote back, picked from the lead's people
// or typed, and where; their address or username (filled in from the
// person picked); and, if they have it, what they wrote. Kept on the lead
// and shown on its card. It stays open (saving…) until the move works.
export function ReplyDialog({
  open,
  lead,
  fields,
  to,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  lead: { title: string; values: Record<string, unknown> } | null;
  fields: Pick<FieldData, "id" | "kind">[];
  // the stage it's going to
  to: string;
  onCancel: () => void;
  // the error to show, or nothing when it worked
  onConfirm: (reply: ReplyInput) => Promise<string | undefined | void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const people: Contact[] = lead ? leadPeople(lead.values, fields) : [];
  const [person, setPerson] = useState<string>("");
  const [name, setName] = useState("");
  const [on, setOn] = useState("");
  const [from, setFrom] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      // one person on the lead: them, to start with
      const only = people.length === 1 ? people[0] : null;
      setPerson(only ? only.id : people.length ? "" : SOMEONE_ELSE);
      setName(only?.name.trim() ?? "");
      setOn("");
      setFrom("");
      setText("");
      setError(null);
      setBusy(false);
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open, mounted]); // eslint-disable-line react-hooks/exhaustive-deps

  const picked = people.find((p) => p.id === person) ?? null;
  // their address or username on that platform, from the person picked
  const handleOn = (c: Contact | null, p: string) => c?.channels.find((ch) => ch.kind === p && ch.value.trim())?.value.trim() ?? "";
  const label = (c: Contact) => c.name.trim() || c.channels.find((ch) => ch.value.trim())?.value.trim() || "No name";
  const pickPerson = (id: string) => {
    setPerson(id);
    const c = people.find((p) => p.id === id) ?? null;
    setName(c ? c.name.trim() || label(c) : "");
    if (on) setFrom(handleOn(c, on));
  };
  const pickOn = (p: string) => {
    setOn(p);
    setFrom(handleOn(picked, p));
  };
  const ready = !!name.trim() && !!on;

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    let err: string | undefined | void;
    try {
      err = await onConfirm({ who: name.trim(), on, from: from.trim(), text: text.trim() });
    } catch {
      err = "That couldn't be saved. Check your connection and try again.";
    }
    setBusy(false);
    if (err) setError(err);
  }

  if (!mounted) return null;
  const chip = "chip flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs";
  const input = "w-full rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-sm text-foreground ring-1 ring-white/[0.08] outline-none! placeholder:text-muted/60 focus:ring-accent/50";
  return createPortal(
    <dialog
      ref={ref}
      {...closeOnBackdrop}
      onClose={() => open && onCancel()}
      // clicks here must not reach a card or row it was opened from
      onClick={(e) => {
        closeOnBackdrop.onClick(e);
        e.stopPropagation();
      }}
      className="glass fixed top-1/2 left-1/2 m-0 max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-0 text-foreground"
    >
      <form
        method="dialog"
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          submit();
        }}
      >
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-400/10 text-emerald-300">
            <Reply size={16} />
          </span>
          <div className="min-w-0 pt-0.5">
            <p className="text-sm font-medium">Who replied{lead ? ` to ${lead.title}` : ""}?</p>
            <p className="mt-0.5 text-xs text-muted">It moves to {to}, and who and where show on its card.</p>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted">Who</p>
          {people.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {people.map((c) => (
                <button key={c.id} type="button" aria-pressed={person === c.id} onClick={() => pickPerson(c.id)} className={chip}>
                  {label(c)}
                  {c.role.trim() && <span className="text-muted">· {c.role.trim()}</span>}
                </button>
              ))}
              <button type="button" aria-pressed={person === SOMEONE_ELSE} onClick={() => pickPerson(SOMEONE_ELSE)} className={chip}>
                Someone else
              </button>
            </div>
          )}
          {(person === SOMEONE_ELSE || (picked && !picked.name.trim())) && (
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Their name" maxLength={200} className={input} />
          )}
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted">Where</p>
          <div className="flex flex-wrap gap-1.5">
            {REPLY_PLATFORMS.map((p) => (
              <button key={p} type="button" aria-pressed={on === p} onClick={() => pickOn(p)} className={chip}>
                {ICON[p]} {PLATFORM_NAME[p]}
              </button>
            ))}
          </div>
          {on && (
            <input
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              type={on === "email" ? "email" : "text"}
              placeholder={on === "email" ? "Their email (optional)" : `Their ${PLATFORM_NAME[on as "instagram" | "linkedin"]} username (optional)`}
              maxLength={200}
              className={input}
            />
          )}
        </div>

        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Paste what they wrote (optional)" className={`${input} resize-y leading-relaxed`} />

        {error && (
          <p role="alert" className="fade-in text-xs text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="btn btn-sm btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={!ready || busy} className="btn btn-sm btn-glow disabled:opacity-50">
            {busy ? "Saving…" : `Move to ${to}`}
          </button>
        </div>
      </form>
    </dialog>,
    document.querySelector(".app-root") ?? document.body,
  );
}
