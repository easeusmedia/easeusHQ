"use client";

import { useId, useState } from "react";
import { AlertTriangle, ArrowUpRight, CalendarDays, Check, CircleChevronDown, Copy, Eye, Globe, Hash, Link2, Mail, MapPin, Mic, Pencil, Phone, Pin, Plus, Quote, SquareCheck, Tags, Trash2, Type, Users, X, type LucideIcon } from "lucide-react";
import { handleOf, isFilled, linkName, pagePinned, pagePlatform, sameUrl, type ChannelKind, type Contact, type FieldData, type FieldKind, type LinkValue, type PagePlatform } from "@/lib/space";
import type { ChannelStats } from "@/lib/channelStats";
import { InstagramIcon, LinkedinIcon, NotionIcon, XIcon, YoutubeIcon } from "../../PlatformIcon";
import { channelHref, CheckboxEditor, CountEditor, DateEditor, dayLabel, hrefOf, TagEditor } from "./values";

// What's known about a lead, read at a glance (Abhishek, 17 Oct 2026: minimal,
// balanced, no boxes): who it is (their picture, name, where, and their
// pages as icons), its numbers, anything still to check, the people to write
// to with their email addresses, the channel's latest uploads, and the rest
// as quiet rows. Only what's filled shows. Editing is under the two links at
// the foot (LeadPeek).

const HANDLE: Partial<Record<ChannelKind, { Icon: React.ComponentType<{ size?: number; className?: string }>; name: string }>> = {
  youtube: { Icon: YoutubeIcon, name: "YouTube" },
  instagram: { Icon: InstagramIcon, name: "Instagram" },
  linkedin: { Icon: LinkedinIcon, name: "LinkedIn" },
  x: { Icon: XIcon, name: "X" },
  phone: { Icon: Phone, name: "Phone" },
  other: { Icon: Globe, name: "Link" },
};
const LABEL = "text-[11px] font-medium tracking-wide text-muted uppercase";

function CopyButton({ text, className = "" }: { text: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      aria-label={`Copy ${text}`}
      title="Copy"
      className={`grid size-7 shrink-0 place-items-center rounded-lg text-muted transition-[color,background-color,opacity] hover:bg-white/[0.08] hover:text-foreground ${className}`}
    >
      {done ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
    </button>
  );
}

// a picture, else the name's initials on a soft circle
function Face({ src, name, size = 56 }: { src: string | null; name: string; size?: number }) {
  const letters = name
    .replace(/^(dr\.?|mr\.?|ms\.?)\s+/i, "")
    .split(/[\s|/,-]+/)
    // words only: "Test · Two people" is TT, not T·
    .filter((w) => /^[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- a small picture saved with the lead's channel read
    <img src={src} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover ring-1 ring-white/10" style={{ width: size, height: size }} />
  ) : (
    <span className="grid shrink-0 place-items-center rounded-full bg-linear-to-br from-sky-400/25 to-violet-400/20 font-semibold text-foreground/85 ring-1 ring-white/10" style={{ width: size, height: size, fontSize: size * 0.34 }}>
      {letters || "?"}
    </span>
  );
}

// a number read from a count, or text that is one ("20,400", "1.2K")
const NUMERIC = /^[\d][\d,.]*\s*[KkMm]?$/;
function numberOf(f: FieldData, v: unknown): string | null {
  if (f.kind === "count") {
    const n = (v as { n: number | null } | null)?.n;
    return n == null ? null : n.toLocaleString("en-GB");
  }
  if (f.kind !== "text" || typeof v !== "string" || !NUMERIC.test(v.trim())) return null;
  // "20400" reads as "20,400"; "20,400" and "1.2K" stay as written
  return /^\d+$/.test(v.trim()) ? Number(v.trim()).toLocaleString("en-GB") : v.trim();
}
const named = (f: FieldData, re: RegExp) => re.test(f.name.trim());
const tagNames = (f: FieldData, v: unknown) => (Array.isArray(v) ? (v as string[]).flatMap((id) => f.options.filter((o) => o.id === id).map((o) => o.name)) : []);

// a section's small heading, with Edit (Done while editing) at its right
// form: while editing, Done saves that form (the contact's: Abhishek, 4 Dec
// 2026, an email taken off and Done pressed was never saved)
function Head({ title, editing, onEdit, form }: { title: string; editing?: boolean; onEdit?: () => void; form?: string }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <p className={LABEL}>{title}</p>
      {onEdit && <EditButton editing={editing} onEdit={onEdit} label={`Edit ${title.toLowerCase()}`} form={editing ? form : undefined} />}
    </div>
  );
}
function EditButton({ editing, onEdit, label, form }: { editing?: boolean; onEdit: () => void; label: string; form?: string }) {
  // always a plain button: one that turned into the form's submit as Edit
  // opened it sent that same click on as a submit, closing it at once
  function click() {
    const f = form ? document.getElementById(form) : null;
    if (f instanceof HTMLFormElement) f.requestSubmit();
    else onEdit();
  }
  return (
    <button type="button" onClick={click} aria-pressed={!!editing} aria-label={editing ? "Done" : label} className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground">
      {editing ? <Check size={12} /> : <Pencil size={11} />}
      {editing ? "Done" : "Edit"}
    </button>
  );
}

const PLATFORM_BADGE: Record<string, { Icon: React.ComponentType<{ size?: number; className?: string }>; tone: string }> = {
  youtube: { Icon: YoutubeIcon, tone: "bg-red-500" },
  instagram: { Icon: InstagramIcon, tone: "bg-pink-500" },
  linkedin: { Icon: LinkedinIcon, tone: "bg-sky-600" },
};

// The lead's profile, in two parts, everything a list (Abhishek, 19 Oct
// 2026: "bring the previous thing where everything is in the list format"):
// - the CHANNEL: its picture and name, then its numbers, its pages and the
//   rest as even rows (icon on the left, plain name, the value or handle in
//   grey), and its latest uploads. Edit opens the channel's details as a form.
//   The working tags (opener, version, meme board) stay off it.
// - the CONTACT: the person picked on the tabs at the top (whose messages
//   show), as rows too: email addresses to copy, phone, their own pages.
//   Edit opens them as a form. The + at the top adds one, here.
export function LeadProfile({
  title,
  podcast = null,
  fields,
  values,
  person,
  channel,
  editingDetails,
  onEditDetails,
  fieldLabel,
  onSaveValue,
  adding,
  onCancelAdd,
  onSavePerson,
  onRemovePerson,
  onPin,
  onPinPage,
}: {
  title: string;
  // the show's name, when it isn't the lead's (lib/space podcastName)
  podcast?: string | null;
  fields: FieldData[];
  values: Record<string, unknown>;
  person: Contact | null;
  channel: { stats: ChannelStats | null; at: string | null; reading: boolean } | null;
  editingDetails: boolean;
  onEditDetails: () => void;
  fieldLabel: (f: FieldData) => React.ReactNode;
  onSaveValue: (fieldId: string, v: unknown) => void;
  adding: boolean;
  onCancelAdd: () => void;
  onSavePerson: (c: Contact) => Promise<boolean>;
  onRemovePerson: (id: string) => void;
  // pins a detail to the board's cards, or unpins it (whoever sets the app
  // up), the country too; a page, by its links property's pins (`channel`:
  // the lead's channel's page, pinned by default)
  onPin?: (f: FieldData) => void;
  onPinPage?: (f: FieldData, url: string, channel: string | null) => void;
}) {
  // the person's details open as a form (theirs: switching person closes it)
  const [editing, setEditing] = useState<string | null>(null);
  const contactsField = fields.find((f) => f.kind === "contacts");
  const people = (contactsField && Array.isArray(values[contactsField.id]) ? (values[contactsField.id] as Contact[]) : []).filter((p) => p.name.trim() || p.channels.some((c) => c.value.trim()));
  const who = (person && people.find((p) => p.id === person.id)) ?? people[0] ?? null;
  const shown = fields.filter((f) => f.kind !== "contacts" && !named(f, WORKING));
  // the form has them too, last, so they can still be set
  const editable = [...shown, ...fields.filter((f) => f.kind !== "contacts" && named(f, WORKING))];
  const details = shown.filter((f) => isFilled(f.kind, values[f.id]));
  // the numbers (and where it is) first, then the links, then the rest
  const numbers = details.filter((f) => numberOf(f, values[f.id]) != null || (f.kind === "select" && named(f, /^country$/i)));
  const linkFields = details.filter((f) => f.kind === "links");
  const rest = details.filter((f) => !numbers.includes(f) && !linkFields.includes(f));
  // the channel's pages: the lead's own links, each once; two with one name
  // are told apart. A person's own LinkedIn or Instagram stays with them.
  // (A link whose address isn't a web address still shows, as words.)
  const seenUrl = new Set<string>();
  const seenName = new Map<string, number>();
  const pages = linkFields
    .flatMap((f) => (values[f.id] as LinkValue[]).flatMap((l) => (l.url.trim() || l.label.trim() ? [{ field: f, href: hrefOf("other", l.url) ?? l.url.trim(), base: linkName(l.label, l.url) || l.url.trim() }] : [])))
    .filter((l) => !seenUrl.has(sameUrl(l.href)) && seenUrl.add(sameUrl(l.href)))
    .map((l) => {
      const n = (seenName.get(l.base) ?? 0) + 1;
      seenName.set(l.base, n);
      return { field: l.field, href: l.href, name: n > 1 ? `${l.base} · ${n}` : l.base, platform: pagePlatform(l.href) };
    });
  // the lead's channel: its YouTube channel, else its Instagram, as the cards
  // read it; one kept only on a contact (an Instagram) gets a row here too,
  // under the board's links property, so its pin is in reach
  const channelUrl = channelHref(values, fields);
  const linksField = fields.find((f) => f.kind === "links");
  if (channelUrl && linksField && !pages.some((p) => sameUrl(p.href) === sameUrl(channelUrl)))
    pages.unshift({ field: linksField, href: channelUrl, name: linkName("", channelUrl), platform: pagePlatform(channelUrl) });
  const channelUrls = new Set(pages.map((l) => sameUrl(l.href)));
  // the picked person as the tabs at the top call them (a number when two share a name)
  const whoName = (() => {
    if (!who) return "";
    const base = (p: Contact) => (p.name.trim() || title).toLowerCase();
    const n = people.slice(0, people.indexOf(who) + 1).filter((p) => base(p) === base(who)).length;
    return n > 1 ? `${who.name.trim() || title} · ${n}` : who.name.trim() || title;
  })();
  const recent = (channel?.stats?.recent ?? []).filter((r) => r.views != null);
  // the channel's one picture (Abhishek, 23 Oct 2026: not YouTube's and Instagram's both): its YouTube one, else the one it has
  const stats = channel?.stats;
  const faces = Object.entries(stats?.avatars ?? {}).filter((e): e is [string, string] => !!e[1]);
  const face = faces.find(([p]) => p === "youtube") ?? faces[0] ?? (stats?.avatar ? ([stats.platform, stats.avatar] as [string, string]) : undefined);
  const SECTION = "px-5 py-5";
  const editingWho = !!who && editing === who.id;
  const contactForm = useId();

  return (
    <div className="flex flex-col divide-y divide-white/[0.06]">
      {/* the channel */}
      <section className={SECTION}>
        <Head title="Channel" editing={editingDetails} onEdit={editable.length ? onEditDetails : undefined} />
        <div className="mb-5 flex min-w-0 items-center gap-3">
          <Picture face={face} name={title} />
          <div className="min-w-0">
            <p className="text-sm leading-snug font-semibold break-words text-foreground">{title}</p>
            {podcast && (
              <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[12.5px] text-muted" title="Podcast">
                <Mic size={12} className="shrink-0" />
                <span className="break-words">{podcast}</span>
              </p>
            )}
          </div>
        </div>
        {editingDetails ? (
          <DetailsForm fields={editable} values={values} label={fieldLabel} onSave={onSaveValue} />
        ) : (
          (numbers.length > 0 || pages.length > 0 || rest.length > 0) && (
            <div className="-my-1 flex flex-col">
              {numbers.map((f) => (
                <FactRow key={f.id} field={f} value={values[f.id]} onPin={onPin ? () => onPin(f) : undefined} />
              ))}
              {pages.map((l, i) => (
                <LinkRow
                  key={`page-${i}`}
                  href={l.href}
                  name={l.name}
                  sub={handleOf(l.href)}
                  platform={l.platform}
                  pin={onPinPage && /^(https?:|mailto:|tel:)/i.test(l.href) ? { on: pagePinned(l.field.pins, l.href, channelUrl), toggle: () => onPinPage(l.field, l.href, channelUrl) } : undefined}
                />
              ))}
              {rest.map((f) => (
                <FactRow key={f.id} field={f} value={values[f.id]} onPin={onPin ? () => onPin(f) : undefined} />
              ))}
            </div>
          )
        )}
        {/* its latest uploads, part of the channel */}
        {!editingDetails && (channel?.reading || recent.length > 0) && (
          <div className="mt-6">
            <p className={`${LABEL} mb-3`}>Latest {channel?.stats?.platform === "instagram" ? "reels" : "videos"}</p>
            <ChannelView channel={channel!.stats} at={channel!.at} reading={channel!.reading} />
          </div>
        )}
      </section>

      {/* the contact: the person picked on the tabs, or the one the + is adding */}
      {adding ? (
        <section className={SECTION}>
          <Head title="New contact" />
          <ContactForm key="new" initial={null} onSave={onSavePerson} onCancel={onCancelAdd} />
        </section>
      ) : (
        who && (
          <section className={SECTION}>
            <Head title="Contact" editing={editingWho} onEdit={() => setEditing(editingWho ? null : who.id)} form={contactForm} />
            {editingWho ? (
              <ContactForm
                key={who.id}
                id={contactForm}
                initial={who}
                onSave={async (c) => {
                  if (await onSavePerson(c)) setEditing(null);
                }}
                onCancel={() => setEditing(null)}
                onRemove={() => {
                  onRemovePerson(who.id);
                  setEditing(null);
                }}
              />
            ) : (
              <div key={who.id} className="fade-in">
                {/* their name when it says more than the channel's does */}
                <PersonBlock person={who} name={whoName} named={whoName.toLowerCase() !== title.toLowerCase() || !!who.role} channelUrls={channelUrls} />
              </div>
            )}
          </section>
        )
      )}
    </div>
  );
}

// the channel's picture with its platform's badge; else its initials
function Picture({ face, name }: { face: [string, string] | undefined; name: string }) {
  if (!face) return <Face src={null} name={name} size={44} />;
  const [platform, src] = face;
  const badge = PLATFORM_BADGE[platform];
  return (
    <span className="relative block shrink-0" title={`${HANDLE[platform as ChannelKind]?.name ?? platform} picture`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small picture saved with the lead's channel read */}
      <img src={src} alt="" referrerPolicy="no-referrer" className="size-11 rounded-full object-cover ring-2 ring-black/40" />
      {badge && (
        <span className={`absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full text-white ring-2 ring-black/40 ${badge.tone}`}>
          <badge.Icon size={9} />
        </span>
      )}
    </span>
  );
}

// a person's pages (not their email addresses or phone), each with its address
const PAGE_ORDER: ChannelKind[] = ["youtube", "instagram", "linkedin", "x", "other"];
function pagesOf(c: Contact): { kind: ChannelKind; href: string; name: string }[] {
  return c.channels
    .filter((ch) => ch.kind !== "email" && ch.kind !== "phone" && ch.value.trim())
    .sort((a, b) => PAGE_ORDER.indexOf(a.kind) - PAGE_ORDER.indexOf(b.kind))
    .flatMap((ch) => {
      const href = hrefOf(ch.kind, ch.value);
      return href ? [{ kind: ch.kind, href, name: ch.kind === "other" ? linkName("", href) : (HANDLE[ch.kind]?.name ?? "Link") }] : [];
    });
}

// the working tags that drive the sequence, not anything to read when writing
export const WORKING = /^(opener|version|meme board)$/i;
const CIRCLE = "grid size-8 shrink-0 place-items-center rounded-full";
// a detail's icon by what it is, else by its kind
const FIELD_ICON: [RegExp, LucideIcon, string][] = [
  [/subscriber|follower|fans|audience/i, Users, "bg-sky-400/10 text-sky-300"],
  [/view|plays|reach/i, Eye, "bg-violet-400/10 text-violet-300"],
  [/country|city|location|region/i, MapPin, "bg-emerald-400/10 text-emerald-300"],
  [/^bio$|about/i, Quote, "bg-white/[0.06] text-foreground/70"],
  [/to check/i, AlertTriangle, "bg-amber-400/10 text-amber-300"],
];
const KIND_ICON: Record<FieldKind, LucideIcon> = { select: CircleChevronDown, multi: Tags, count: Hash, contacts: Users, links: Link2, checkbox: SquareCheck, date: CalendarDays, text: Type };
function iconOf(f: FieldData): { Icon: LucideIcon; tone: string } {
  const hit = FIELD_ICON.find(([re]) => re.test(f.name));
  return hit ? { Icon: hit[1], tone: hit[2] } : { Icon: KIND_ICON[f.kind], tone: "bg-white/[0.06] text-foreground/70" };
}

type Platform = PagePlatform;
const PLATFORM_TONE: Record<Platform, string> = {
  youtube: "bg-red-500/10 text-red-400",
  instagram: "bg-pink-500/10 text-pink-400",
  linkedin: "bg-sky-500/10 text-sky-400",
  x: "bg-white/[0.06] text-foreground/80",
  notion: "bg-white/[0.06]",
  phone: "bg-emerald-400/10 text-emerald-300",
  email: "bg-sky-400/10 text-sky-300",
  other: "bg-white/[0.06] text-foreground/70",
};
// a platform's icon in a soft circle (the details form's links)
function PlatformIcon({ platform, size = 14 }: { platform: Platform; size?: number }) {
  return (
    <span className={`${CIRCLE} ${PLATFORM_TONE[platform]}`}>
      <ChipIcon platform={platform} size={size} />
    </span>
  );
}
// a platform's icon on its own, in its colour
const ICON_TONE: Record<Platform, string> = { youtube: "text-red-400", instagram: "text-pink-400", linkedin: "text-sky-400", x: "text-foreground/80", notion: "", phone: "text-emerald-300", email: "text-sky-300", other: "text-muted" };
export function ChipIcon({ platform, size = 13 }: { platform: Platform; size?: number }) {
  if (platform === "notion") return <NotionIcon size={size} className="text-foreground" />;
  const Icon = { youtube: YoutubeIcon, instagram: InstagramIcon, linkedin: LinkedinIcon, x: XIcon, phone: Phone, email: Mail, other: Globe }[platform];
  return <Icon size={size} className={`shrink-0 ${ICON_TONE[platform]}`} />;
}

// a page as a row: its icon on the left in a soft circle, its plain name, the
// handle it's known by in grey, an arrow on hover (words alone when the
// address isn't a web address)
const CHIP = "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5 text-xs text-foreground/85";
const ROW = "group/link -mx-1.5 flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1 text-[13px] text-foreground/85";
function LinkRow({ href, name, sub, platform, pin }: { href: string; name: string; sub?: string | null; platform: Platform; pin?: { on: boolean; toggle: () => void } }) {
  const inner = (
    <>
      <PlatformIcon platform={platform} />
      <span className="min-w-0 flex-1 truncate">
        {name}
        {sub && sub !== name && <span className="ml-2 text-xs text-muted">{sub}</span>}
      </span>
    </>
  );
  const row = !/^(https?:|mailto:|tel:)/i.test(href) ? (
    <span className={`${ROW} min-w-0 flex-1`}>{inner}</span>
  ) : (
    <a href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer" className={`${ROW} min-w-0 flex-1 transition-colors hover:bg-white/[0.04] hover:text-foreground`}>
      {inner}
      <ArrowUpRight size={13} className="shrink-0 text-muted opacity-0 transition-opacity group-hover/link:opacity-100" />
    </a>
  );
  if (!pin) return row;
  return (
    <div className="group/fact flex min-w-0 items-center gap-1">
      {row}
      <PinButton name={name} on={pin.on} onClick={pin.toggle} />
    </div>
  );
}

// a detail as a row the size of a page's: its icon, its name, its value in
// grey (a number as "20,400", a choice by name). A long value wraps under,
// the icon staying by its first line.
function FactRow({ field, value, onPin }: { field: FieldData; value: unknown; onPin?: () => void }) {
  const { Icon, tone } = iconOf(field);
  const remark = field.kind === "count" ? (value as { remark?: string }).remark?.trim() : "";
  return (
    <div className="group/fact -mx-1.5 flex min-w-0 items-start gap-2.5 px-1.5 py-1 text-[13px] text-foreground/85">
      <span className={`${CIRCLE} ${tone}`}>
        <Icon size={14} />
      </span>
      <span className="flex min-h-8 min-w-0 flex-1 items-center">
        <span className="min-w-0 break-words">
          {field.name}
          <span className="ml-2 text-xs text-muted tabular-nums">
            {numberOf(field, value) ?? <DetailValue field={field} value={value} />}
            {remark && ` · ${remark}`}
          </span>
        </span>
      </span>
      {onPin && <PinButton name={field.name} on={field.onCard} onClick={onPin} />}
    </div>
  );
}

// pinned, it shows on the lead's card on the board (Abhishek, 3 Nov 2026);
// unpinned, the pin shows on hover
function PinButton({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={on ? `Unpin ${name} from the cards` : `Pin ${name} to the cards`}
      title={on ? "Unpin from the cards" : "Pin to the cards"}
      className={`grid size-8 shrink-0 place-items-center rounded-lg transition-[opacity,color,background-color] duration-150 hover:bg-white/[0.06] focus-visible:opacity-100 ${
        on ? "text-accent" : "text-muted opacity-0 group-hover/fact:opacity-100 hover:text-foreground pointer-coarse:opacity-100"
      }`}
    >
      <Pin size={14} className={on ? "fill-current" : ""} />
    </button>
  );
}

// The person picked on the tabs: their initials, name and role (when it says
// more than the channel's name), then everything about them as rows: email
// addresses (to copy), phone, their own pages (the channel's are above)
function PersonBlock({ person, name, named, channelUrls }: { person: Contact; name: string; named: boolean; channelUrls: Set<string> }) {
  const emails = person.channels.filter((c) => c.kind === "email" && c.value.trim());
  const phones = person.channels.filter((c) => c.kind === "phone" && c.value.trim()).flatMap((c) => { const href = hrefOf("phone", c.value); return href ? [{ href, name: c.value.trim() }] : []; });
  const pages = pagesOf(person).filter((p) => !channelUrls.has(sameUrl(p.href)));
  const rows = emails.length + phones.length + pages.length;
  return (
    <div className="flex flex-col gap-4">
      {named && (
        <div className="flex min-w-0 items-center gap-3">
          <Face src={null} name={name} size={36} />
          <p className="min-w-0 text-sm leading-snug font-medium break-words text-foreground">
            {name}
            {person.role && <span className="block text-xs font-normal text-muted">{person.role}</span>}
          </p>
        </div>
      )}
      {rows > 0 && (
        <div className="-my-1 flex flex-col">
          {emails.map((c, i) => (
            <div key={i} className={`${ROW} transition-colors hover:bg-white/[0.04]`}>
              <PlatformIcon platform="email" />
              <a href={`mailto:${c.value.trim()}`} className="min-w-0 flex-1 truncate hover:text-foreground">
                {c.value.trim()}
              </a>
              <CopyButton text={c.value.trim()} className="opacity-0 group-hover/link:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" />
            </div>
          ))}
          {phones.map((p, i) => (
            <LinkRow key={`tel-${i}`} href={p.href} name={p.name} platform="phone" />
          ))}
          {pages.map((p, i) => (
            <LinkRow key={i} href={p.href} name={p.name} sub={handleOf(p.href)} platform={p.kind === "other" ? pagePlatform(p.href) : (p.kind as Platform)} />
          ))}
        </div>
      )}
    </div>
  );
}

// A detail's value in words: a list to check as a warning, choices by name
function DetailValue({ field, value }: { field: FieldData; value: unknown }) {
  if (named(field, /^to check$/i)) {
    const lines = field.kind === "text" ? String(value).split("\n").filter((x) => x.trim()) : tagNames(field, value);
    return <span className="text-amber-200/90">{lines.map((l) => l.trim()).join(", ")}</span>;
  }
  if (field.kind === "select" || field.kind === "multi") return <>{tagNames(field, value).map(plainOption).join(", ")}</>;
  if (field.kind === "checkbox") return <>Yes</>;
  if (field.kind === "count") return <>{String((value as { n: number | null }).n ?? "")}</>;
  if (field.kind === "date" && typeof value === "string") return <>{dayLabel(value)}</>;
  return <span className="whitespace-pre-wrap">{String(value)}</span>;
}
// a choice without its code ("D1 · Old hit still on top": "Old hit still on top")
const plainOption = (name: string) => name.replace(/^\w\d?\s*·\s*/, "");

// The details as a form (Edit on Details): each with its icon and name above
// a plain box. Words save on leaving the box (Enter leaves it), choices save
// on a tap, and each link is its name over its address.
function DetailsForm({ fields, values, label, onSave }: { fields: FieldData[]; values: Record<string, unknown>; label: (f: FieldData) => React.ReactNode; onSave: (fieldId: string, v: unknown) => void }) {
  return (
    <div className="fade-in flex flex-col gap-5">
      {fields.map((f) => {
        const { Icon, tone } = iconOf(f);
        return (
          <div key={f.id} className="flex min-w-0 flex-col gap-2">
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
              <span className={`grid size-5 shrink-0 place-items-center rounded-full ${tone}`}>
                <Icon size={11} />
              </span>
              <span className="flex min-w-0">{label(f)}</span>
            </span>
            <FieldInput field={f} value={values[f.id]} save={(v) => onSave(f.id, v)} />
          </div>
        );
      })}
    </div>
  );
}

function FieldInput({ field, value, save }: { field: FieldData; value: unknown; save: (v: unknown) => void }) {
  switch (field.kind) {
    case "text":
      return <WordsInput value={value} save={save} />;
    case "select":
    case "multi":
      return <ChoiceInput field={field} value={value} save={save} />;
    case "links":
      return <LinksInput value={value} save={save} />;
    case "count":
      return <CountEditor value={value} save={save} />;
    case "checkbox":
      return <CheckboxEditor field={field} value={value} save={save} />;
    case "date":
      return <DateEditor value={value} save={save} />;
    default:
      return null;
  }
}

function WordsInput({ value, save }: { value: unknown; save: (v: string | null) => void }) {
  const saved = typeof value === "string" ? value : "";
  const [text, setText] = useState(saved);
  return (
    <textarea
      rows={1}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== saved.trim() && save(text.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      placeholder="Empty"
      className={`${FORM_INPUT} field-sizing-content resize-none`}
    />
  );
}

// one choice (or several) as pills, saved on a tap; a tap on the one picked
// clears it. The + opens the tag list, to find or create one (and, for whoever
// sets the app up, rename or delete them).
function ChoiceInput({ field, value, save }: { field: FieldData; value: unknown; save: (v: string[] | null) => void }) {
  const on = Array.isArray(value) ? (value as string[]) : [];
  function toggle(id: string) {
    const next = on.includes(id) ? on.filter((x) => x !== id) : field.kind === "select" ? [id] : [...on, id];
    save(next.length ? next : null);
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {field.options.map((o) => (
        <button key={o.id} type="button" aria-pressed={on.includes(o.id)} onClick={() => toggle(o.id)} className="chip rounded-full px-3 py-1 text-xs">
          {plainOption(o.name)}
        </button>
      ))}
      <TagEditor field={field} value={value} save={save} trigger={{ button: <Plus size={13} />, label: `Add to ${field.name}`, className: "chip grid size-7 place-items-center rounded-full" }} />
    </div>
  );
}

// each link: its icon, then its name over its address in one box, and a
// remove. The name shows short ("YouTube"), but what's stored stays as it is
// until it's typed over (the channel read finds "YouTube channel" by name).
type LinkRowState = LinkValue & { typed: string | null };
const rowsOf = (v: unknown): LinkRowState[] => (Array.isArray(v) ? (v as LinkValue[]) : []).map((l) => ({ label: l.label, url: l.url, typed: null }));
const keptLinks = (ls: LinkRowState[]) => ls.map((l) => ({ label: (l.typed ?? l.label).trim(), url: l.url.trim() })).filter((l) => l.url || l.label);
function LinksInput({ value, save }: { value: unknown; save: (v: LinkValue[] | null) => void }) {
  const [links, setLinks] = useState(() => rowsOf(value));
  const [focus, setFocus] = useState<number | null>(null);
  const [last, setLast] = useState(() => JSON.stringify(keptLinks(rowsOf(value))));
  // a save that failed (or a change from elsewhere) puts back what's stored
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    const now = JSON.stringify(keptLinks(rowsOf(value)));
    if (now !== last) {
      setLinks(rowsOf(value));
      setLast(now);
    }
  }
  function commit(next: LinkRowState[]) {
    const k = keptLinks(next);
    const s = JSON.stringify(k);
    if (s === last) return;
    setLast(s);
    save(k.length ? k : null);
  }
  const set = (i: number, patch: Partial<LinkRowState>) => setLinks((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="flex flex-col gap-2">
      {links.map((l, i) => (
        <div key={i} className="flex min-w-0 items-center gap-2.5">
          <PlatformIcon platform={pagePlatform(l.url)} />
          <div className="flex min-w-0 flex-1 flex-col rounded-lg border border-white/[0.08] bg-white/[0.02] transition-colors focus-within:border-accent/40">
            <input value={l.typed ?? (l.label.trim() ? linkName(l.label, l.url) : "")} onChange={(e) => set(i, { typed: e.target.value })} onBlur={() => commit(links)} placeholder={l.url.trim() ? linkName("", l.url) : "Name"} aria-label="Name" className="bg-transparent px-3 pt-1.5 text-[13px] text-foreground outline-none! placeholder:text-muted/60" />
            <input autoFocus={focus === i} value={l.url} onChange={(e) => set(i, { url: e.target.value })} onBlur={() => commit(links)} placeholder="https://…" aria-label="Address" className="bg-transparent px-3 pb-1.5 text-xs text-muted outline-none! placeholder:text-muted/45 focus:text-foreground/80" />
          </div>
          <button
            type="button"
            onClick={() => {
              const next = links.filter((_, j) => j !== i);
              setLinks(next);
              commit(next);
            }}
            aria-label="Remove this link"
            title="Remove"
            className="grid size-7 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-white/[0.06] hover:text-rose-300"
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => {
          setFocus(links.length);
          setLinks([...links, { label: "", url: "", typed: null }]);
        }}
        className="flex w-fit items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-white/[0.05] hover:text-foreground"
      >
        <Plus size={13} /> Add link
      </button>
    </div>
  );
}

// A person's details as a form: their name and role, their email addresses
// (one a line), and their pages and phone, one box each. For the + at the
// top of the window (a new contact) and for a person's own Edit (with
// Remove). Anything more they have (a second LinkedIn, a second phone) is
// listed under the boxes, each with its own remove, so nothing is out of reach.
const FORM_INPUT = "w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-sm text-foreground outline-none! transition-colors placeholder:text-muted/50 focus:border-accent/40";
const HANDLE_KINDS: { kind: ChannelKind; label: string; hint: string }[] = [
  { kind: "linkedin", label: "LinkedIn", hint: "linkedin.com/in/…" },
  { kind: "instagram", label: "Instagram", hint: "instagram.com/… or @handle" },
  { kind: "youtube", label: "YouTube", hint: "youtube.com/@…" },
  { kind: "x", label: "X", hint: "x.com/… or @handle" },
  { kind: "other", label: "Website", hint: "their site" },
  { kind: "phone", label: "Phone", hint: "+44 …" },
];
// id: its form's, for a Done outside it to save it too
export function ContactForm({ id, initial, onSave, onCancel, onRemove }: { id?: string; initial: Contact | null; onSave: (c: Contact) => unknown; onCancel: () => void; onRemove?: () => void }) {
  const channels = initial?.channels ?? [];
  const firstOf = (kind: ChannelKind) => channels.find((c) => c.kind === kind && c.value.trim());
  const [name, setName] = useState(initial?.name ?? "");
  const [role, setRole] = useState(initial?.role ?? "");
  const [emails, setEmails] = useState(channels.filter((c) => c.kind === "email").map((c) => c.value).join("\n"));
  const [handles, setHandles] = useState<Record<string, string>>(() => Object.fromEntries(HANDLE_KINDS.map((h) => [h.kind, firstOf(h.kind)?.value ?? ""])));
  // the rest: every page or phone beyond the first of its kind
  const [more, setMore] = useState(() => channels.filter((c) => c.kind !== "email" && c.value.trim() && c !== firstOf(c.kind)));
  const [busy, setBusy] = useState(false);
  const filled = !!(name.trim() || role.trim() || emails.trim() || Object.values(handles).some((v) => v.trim()) || more.length);
  async function save() {
    if (busy) return;
    const next = [
      ...emails.split(/[\n,;]+/).map((e) => e.trim()).filter(Boolean).map((value) => ({ kind: "email" as ChannelKind, value })),
      ...HANDLE_KINDS.filter((h) => handles[h.kind]?.trim()).map((h) => ({ kind: h.kind, value: handles[h.kind].trim() })),
      ...more,
    ];
    // a new one with nothing in it isn't added
    if (!filled && !initial) return;
    // nothing changed (or all of it cleared: the bin removes a person): just close
    const same = (list: Contact["channels"]) => JSON.stringify(list.filter((c) => c.value.trim()).map((c) => `${c.kind}:${c.value.trim()}`).sort());
    if (initial && (!filled || (name.trim() === initial.name && role.trim() === initial.role && same(next) === same(initial.channels)))) return onCancel();
    setBusy(true);
    await onSave({ id: initial?.id ?? crypto.randomUUID(), name: name.trim(), role: role.trim(), channels: next });
    setBusy(false);
  }
  return (
    <form
      id={id}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="fade-in flex flex-col gap-3"
    >
      <div className="grid grid-cols-2 gap-2">
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name" className={FORM_INPUT} />
        <input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Role (optional)" aria-label="Role" className={FORM_INPUT} />
      </div>
      <textarea value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="Email addresses, one a line" aria-label="Email addresses" rows={2} className={`${FORM_INPUT} field-sizing-content resize-none`} />
      <div className="flex flex-col gap-2">
        {HANDLE_KINDS.map((h) => (
          <input key={h.kind} value={handles[h.kind] ?? ""} onChange={(e) => setHandles((x) => ({ ...x, [h.kind]: e.target.value }))} placeholder={`${h.label}: ${h.hint}`} aria-label={h.label} className={FORM_INPUT} />
        ))}
      </div>
      {more.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {more.map((c, i) => (
            <span key={i} className={`${CHIP} pr-1`}>
              <ChipIcon platform={c.kind === "phone" ? "phone" : c.kind === "other" ? pagePlatform(hrefOf("other", c.value) ?? c.value) : (c.kind as Platform)} />
              <span className="truncate">{c.value}</span>
              <button type="button" onClick={() => setMore((m) => m.filter((x) => x !== c))} aria-label={`Remove ${c.value}`} title="Remove" className="grid size-5 shrink-0 place-items-center rounded text-muted transition-colors hover:bg-white/[0.08] hover:text-rose-300">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        {onRemove && (
          <button type="button" onClick={onRemove} aria-label="Remove this contact" title="Remove this contact" className="shrink-0 rounded-md p-1.5 text-muted transition-colors hover:text-red-400">
            <Trash2 size={14} />
          </button>
        )}
        <span className="ml-auto flex gap-1.5">
          <button type="button" onClick={onCancel} className="btn btn-sm btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={!filled || busy} className="btn btn-sm btn-glow">
            {busy ? "Saving…" : initial ? "Save" : "Add contact"}
          </button>
        </span>
      </div>
    </form>
  );
}

const ago = (iso: string) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months} ${months === 1 ? "month" : "months"} ago` : `${Math.floor(months / 12)} ${months < 24 ? "year" : "years"} ago`;
};
const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}K` : String(n));

// The channel's latest uploads, read by Apify (lib/leadChannel.ts): when it
// last posted, and each recent video or reel as a bar of its views, so a hit
// or a dip stands out. "Reading…" while a read is under way.
export function ChannelView({ channel, at, reading }: { channel: ChannelStats | null; at: string | null; reading: boolean }) {
  const recent = (channel?.recent ?? []).filter((r) => r.views != null).slice(0, 10);
  if (!recent.length && !reading) return null;
  const max = Math.max(1, ...recent.map((r) => r.views ?? 0));
  const typical = channel?.typicalViews ?? null;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-xs text-muted">
        {channel?.platform === "instagram" ? <InstagramIcon size={13} className="text-pink-400" /> : <YoutubeIcon size={13} className="text-red-400" />}
        {channel?.lastUploadAt && <span>Last {channel.platform === "instagram" ? "post" : "upload"} {ago(channel.lastUploadAt)}</span>}
        <span className="ml-auto">{reading ? <span className="animate-pulse">Reading…</span> : at ? `Read ${ago(at)}` : null}</span>
      </div>
      {recent.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {recent.map((r, i) => {
            const v = r.views ?? 0;
            const hit = typical != null && v >= typical * 3;
            const row = (
              <>
                <span className="flex items-baseline justify-between gap-2 text-[12px]">
                  <span className="min-w-0 truncate text-foreground/85">{r.title || "Untitled"}</span>
                  <span className={`shrink-0 tabular-nums ${hit ? "text-emerald-300" : "text-muted"}`}>{short(v)}</span>
                </span>
                <span className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
                  <span className={`block h-full rounded-full ${hit ? "bg-emerald-400/80" : "bg-accent/70"}`} style={{ width: `${Math.max(2, (v / max) * 100)}%` }} />
                </span>
              </>
            );
            return (
              <li key={i}>
                {r.url ? (
                  <a href={r.url} target="_blank" rel="noopener noreferrer" title={`${r.title}: ${v.toLocaleString("en-GB")} views${r.at ? `, ${ago(r.at)}` : ""}`} className="flex flex-col gap-1 rounded-lg px-1 py-0.5 transition-colors hover:bg-white/[0.04]">
                    {row}
                  </a>
                ) : (
                  <span className="flex flex-col gap-1 px-1 py-0.5">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
