// How far a file going to Drive is: a bar that fills, with its percentage
// (Abhishek, 7 Dec 2026), on the Production board and a client's files alike.
export function Progress({ value, label, className = "" }: { value: number; label?: string; className?: string }) {
  const pct = Math.min(100, Math.round(value * 100));
  return (
    <span className={`flex min-w-0 items-center gap-2 ${className}`}>
      {label && <span className="truncate">{label}</span>}
      <span role="progressbar" aria-label={label ?? "Progress"} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-white/[0.12]">
        <span className="block h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </span>
      <span className="shrink-0 tabular-nums">{pct}%</span>
    </span>
  );
}
