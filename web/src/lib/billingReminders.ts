import { clientBatches, type BillingRule } from "./invoiceBatches.ts";

// When Level 1 is reminded to bill a client (Ashmit, 2 Dec 2026), from the
// same batches the client's page shows (lib/invoiceBatches):
//
//   by batch    once a batch's last video is done: "Batch 9 is done, ready
//               to bill". Nothing while a batch is still being made, and
//               nothing about a batch once the next one has finished work
//               in it (it's been billed by then). It stays until it's
//               cleared, its projects are marked invoiced, or a month passes.
//   by month    two days before the client's billing day ("bills on 24
//               Dec"), then from the day itself ("is due its bill"), until
//               it's cleared, an invoice is made this month, or this month's
//               projects are marked invoiced.
//
// Names only, never amounts: Home is seen by more than Level 1's eyes.
// Pure (no database) so the dates are testable on their own.

export type ReminderClient = {
  id: string;
  name: string;
  slug: string;
  billingCadence: string | null;
  billingDayOfMonth: number | null;
  billingMilestoneCount: number | null;
  billingSizes: unknown;
  // what an invoice is called when it's been named ("batch-9": "INV-0042")
  invoiceNames?: unknown;
  // the newest invoice made in the app, if any
  lastInvoiceAt: Date | null;
  projects: { id: string; status: string; completedAt: Date | null; createdAt: Date; invoiceBatch: string | null; invoiceStatus: string | null }[];
};

// task: the to-do it becomes, if someone makes one of it (home Notices)
export type BillingReminder = { key: string; text: string; href: string; clientId: string; task: string };

const IST = 5.5 * 3_600_000;
const DAY = 86_400_000;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const istDay = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const short = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

// how long a finished batch keeps asking to be billed
const BATCH_WINDOW = 30;
// how early a monthly bill is mentioned
const HEADS_UP = 2;

export function billingReminders(clients: ReminderClient[], today: string): BillingReminder[] {
  return clients.flatMap((c) => {
    const href = `/clients/${c.slug}`;
    const rule: BillingRule = {
      cadence: c.billingCadence === "milestone" || c.billingCadence === "monthly_date" ? c.billingCadence : null,
      dayOfMonth: c.billingDayOfMonth,
      every: c.billingMilestoneCount,
      sizes: c.billingSizes,
    };
    const finished = (p: ReminderClient["projects"][number]) => p.status === "completed" || !!p.completedAt;
    const byId = new Map(c.projects.map((p) => [p.id, p]));
    const marked = (ids: string[]) => ids.some((id) => !!byId.get(id)?.invoiceStatus);

    if (rule.cadence === "milestone" && rule.every && rule.every > 0) {
      // newest first: the newest finished batch, and the one after it
      const batches = clientBatches(c.projects, rule, today);
      const i = batches.findIndex((b) => b.complete);
      if (i < 0) return [];
      const batch = batches[i];
      const next = i > 0 ? batches[i - 1] : null;
      if (next && next.ids.some((id) => finished(byId.get(id)!))) return [];
      if (marked(batch.ids)) return [];
      const doneOn = batch.ids.map((id) => istDay(byId.get(id)!.completedAt ?? byId.get(id)!.createdAt)).sort().at(-1)!;
      if (doneOn < addDays(today, -BATCH_WINDOW)) return [];
      const named = (c.invoiceNames as Record<string, unknown> | null | undefined)?.[batch.key];
      const label = typeof named === "string" && named.trim() ? named.trim() : batch.label;
      return [{ key: `m${c.id}:${batch.key}`, text: `${c.name}: ${label} is done, ready to bill`, href, clientId: c.id, task: `Send the ${label} invoice to ${c.name}` }];
    }

    if (rule.cadence === "monthly_date" && rule.dayOfMonth) {
      const y = Number(today.slice(0, 4));
      const m = Number(today.slice(5, 7));
      const month = today.slice(0, 7);
      const day = rule.dayOfMonth >= 28 ? daysIn(y, m) : Math.min(rule.dayOfMonth, daysIn(y, m));
      const billOn = `${month}-${String(day).padStart(2, "0")}`;
      if (today < addDays(billOn, -HEADS_UP)) return [];
      if (c.lastInvoiceAt && istDay(c.lastInvoiceAt).slice(0, 7) === month) return [];
      const thisMonth = clientBatches(c.projects, rule, today).find((b) => b.key === month);
      if (thisMonth && marked(thisMonth.ids)) return [];
      const text = today < billOn ? `${c.name} bills on ${short(billOn)}` : `${c.name} is due its bill (${short(billOn)})`;
      return [{ key: `b${c.id}:${month}`, text, href, clientId: c.id, task: `Send the ${MONTH_NAMES[m - 1]} invoice to ${c.name}` }];
    }

    return [];
  });
}
