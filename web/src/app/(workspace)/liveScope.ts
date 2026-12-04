// Which changes an open page reloads for (Abhishek, 4 Dec 2026). Every write
// signals its table (scripts/realtime.ts), and every open page used to reload
// on every one: a lead moved, or a client opening a tracked email, reloaded
// everyone's Home and boards, all day. Each reload is the server's time, and
// that ran past Vercel's monthly allowance. A page still updates the moment
// something it shows changes.

// the Sales team's constant writes: only the lead boards and the mail pages show them
const SALES = new Set(["Lead", "LeadEvent", "TrackedMail", "MailMessage", "SentMessage", "StageMessage", "BoardStage", "BoardField", "FieldOption", "TrackedDoc", "DocView"]);
// the work's: never on a lead board or a mail page
const WORK = new Set(["Task", "WorkTask", "TaskShare", "TaskTag", "TaskDateChange", "Project", "ProjectAsset", "Deliverable", "PerformanceEntry", "Feedback", "FeedbackSnapshot", "_TaskToTaskTag", "_TaskTagToWorkTask", "_ProjectAssetToTaskTag"]);

// table: the one that changed (none known: reload, as before)
export function showsChange(path: string, table: string | undefined): boolean {
  if (!table) return true;
  if (table === "Message") return /^\/chat(\/|$)/.test(path);
  // the map and a department's own page (Sales home among them) show a bit of everything
  if (/^\/org(\/[^/]+)?\/?$/.test(path)) return true;
  // a department's portals and boards: leads
  const sales = /^\/org\/[^/]+\/./.test(path) || /^\/(email|mail-tracker)(\/|$)/.test(path);
  if (SALES.has(table)) return sales;
  if (WORK.has(table)) return !sales;
  // people, departments, clients, notices, spaces: everywhere
  return true;
}
