// Rows a server instance keeps between page loads, each with its version
// (Postgres's xmin, which changes with every update of the row): a load reads
// in full only the rows that are new or changed since, and drops the gone
// (Abhishek, 21 Dec 2026: the Sales boards went out of the database whole on
// every load, most of Supabase's free 5 GB a month).
export type Versioned<T> = { versions: Map<string, string>; rows: Map<string, T> };

// what to read again: new, changed, or never read
export function stale(kept: Versioned<unknown> | undefined, now: { id: string; v: string }[]): string[] {
  return now.filter((r) => kept?.versions.get(r.id) !== r.v || !kept.rows.has(r.id)).map((r) => r.id);
}

// the rows as they stand: the fresh ones, else the kept; a row that went
// before it could be read is left out, and asked for again next time
export function refresh<T>(kept: Versioned<T> | undefined, now: { id: string; v: string }[], fresh: Map<string, T>): Versioned<T> {
  const rows = new Map<string, T>();
  for (const { id } of now) {
    const row = fresh.get(id) ?? kept?.rows.get(id);
    if (row !== undefined) rows.set(id, row);
  }
  return { versions: new Map(now.filter((r) => rows.has(r.id)).map((r) => [r.id, r.v])), rows };
}
