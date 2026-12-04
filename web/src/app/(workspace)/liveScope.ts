// Which changes an open page reloads for (Abhishek, 4 Dec 2026). Every write
// signals its table (scripts/realtime.ts), and every open page used to reload
// on every one: a lead moved, or a client opening a tracked email, reloaded
// everyone's Home and boards, all day. Each reload is the server's time, and
// that ran past Vercel's monthly allowance. A page still updates the moment
// something it shows changes.

// the Sales team's constant writes: only the lead boards and the mail pages show them
const SALES = new Set(["Lead", "LeadEvent", "TrackedMail", "MailMessage", "SentMessage", "StageMessage", "BoardStage", "BoardField", "FieldOption"]);
// tracked PDFs and their readings: only the mail pages show them (lib/docTrack)
const DOCS = new Set(["TrackedDoc", "DocView"]);
// the work's: never on a lead board or a mail page
const WORK = new Set(["Task", "WorkTask", "TaskShare", "TaskTag", "TaskDateChange", "Project", "ProjectAsset", "Deliverable", "PerformanceEntry", "Feedback", "FeedbackSnapshot", "_TaskToTaskTag", "_TaskTagToWorkTask", "_ProjectAssetToTaskTag"]);

// What happens outside the team (an email opened, a reply or a document read
// coming in): batched into one reload every so often, not one per open.
// The team's own changes still show at once.
const OUTSIDE = new Set(["TrackedMail", "MailMessage", "TrackedDoc", "DocView"]);
export const fromOutside = (table: string | undefined) => !!table && OUTSIDE.has(table);

// table: the one that changed (none known: reload, as before)
export function showsChange(path: string, table: string | undefined): boolean {
  if (!table) return true;
  if (table === "Message") return /^\/chat(\/|$)/.test(path);
  // leads: Sales home, a department's portals and boards, and the mail pages
  const mail = /^\/(email|mail-tracker)(\/|$)/.test(path);
  if (DOCS.has(table)) return mail;
  const sales = /^\/org\/sales(\/|$)/.test(path) || /^\/org\/[^/]+\/./.test(path) || mail;
  // the map and any other department's own page show a bit of everything
  // (Production's is its board: the work)
  if (!sales && /^\/org(\/[^/]+)?\/?$/.test(path) && !/^\/org\/production\/?$/.test(path)) return true;
  if (SALES.has(table)) return sales;
  if (WORK.has(table)) return !sales;
  // people, departments, clients, notices, spaces: everywhere
  return true;
}
