// What someone has decided about each of their notices (Ashmit, 2 Dec
// 2026): every notice ends as Done, a task (theirs or someone's), Later, or
// forwarded with a remark. Kept per person by the notice's key (a saved notice's id, or
// the key Home works one out under), so the decision holds however its
// words change ("bills on 24 Dec", then "is due its bill").
//
//   done    handled: it doesn't show again
//   later   hidden until that day, then back, and new
//   task    a to-do made from it: shown with who has it and when it's due,
//           red once that's passed; gone once the to-do is done
//   remark  their own words on one Home works out (a saved notice keeps
//           its remark on itself), sent along when it's forwarded
//
// Pure, so the rules are testable on their own (home/page reads and saves it).

export type NoticeDecision = { done?: true; later?: string; task?: string; remark?: string; at: string };
export type NoticeState = Record<string, NoticeDecision>;
export type LinkedTask = { done: boolean; due: string | null; who: string };
export type TaskLine = { who: string; due: string | null; late: boolean };

export const NOTICE_STATE_KEY = (userId: string) => `home.noticeState:${userId}`;

export function readNoticeState(raw: string | null | undefined): NoticeState {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as NoticeState) : {};
  } catch {
    return {};
  }
}

// a decision kept: the newest 200, none older than four months
export function withDecision(state: NoticeState, key: string, d: Omit<NoticeDecision, "at">, today: string): NoticeState {
  const cutoff = shift(today, -120);
  // on top of what's decided already: a remark stays when it's made a task
  const kept = Object.entries({ ...state, [key]: { ...state[key], ...d, at: today } })
    .filter(([, v]) => v.at >= cutoff)
    .sort(([, a], [, b]) => b.at.localeCompare(a.at))
    .slice(0, 200);
  return Object.fromEntries(kept);
}

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// how pressing it is: late first (red), then due (amber), then news
const RANK: Record<string, number> = { rose: 0, amber: 1, accent: 2, neutral: 3 };

// The notices as they should show: decided ones taken off or marked, the
// pressing ones first (otherwise in the order they came). `back`: the keys
// whose Later has come, to clear from the state once shown.
export function applyNoticeState<N extends { key: string; tone: string; fresh?: boolean; remark?: string | null }>(
  notices: N[],
  state: NoticeState,
  tasks: Map<string, LinkedTask>,
  today: string,
): { shown: (N & { task?: TaskLine })[]; back: string[] } {
  const back: string[] = [];
  const shown = notices.flatMap((n) => {
    const d = state[n.key];
    if (!d) return [n];
    if (d.done) return [];
    if (d.later && d.later > today) return [];
    let out: N & { task?: TaskLine } = d.remark && !n.remark ? { ...n, remark: d.remark } : n;
    if (d.later) {
      back.push(n.key);
      out = { ...out, fresh: true };
    }
    const t = d.task ? tasks.get(d.task) : undefined;
    if (!t) return [out];
    if (t.done) return [];
    const late = !!t.due && t.due < today;
    return [{ ...out, task: { who: t.who, due: t.due, late }, ...(late ? { tone: "rose" } : {}) }];
  });
  const rank = (n: { tone: string; task?: TaskLine }) => (n.task?.late ? 0 : (RANK[n.tone] ?? 3));
  return { shown: shown.map((n, i) => ({ n, i })).sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i).map(({ n }) => n), back };
}
