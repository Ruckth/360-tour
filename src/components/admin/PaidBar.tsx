import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";

/** One payment, or one way of paying: what came in, how much of it goes back, and how. */
export type PaidPart = { key: string; label: string; amount: number; back: number; to?: string };

const HATCH = "bg-[repeating-linear-gradient(135deg,var(--muted-foreground)_0_1.5px,transparent_1.5px_6px)]";

/** The same way named once with its sum: "Cash ฿3,000 · Card ฿2,400". */
export function sumByLabel(rows: readonly { label: string; amount: number }[], currency: string) {
  const sums = new Map<string, number>();
  for (const { label, amount } of rows) if (amount > 0) sums.set(label, (sums.get(label) ?? 0) + amount);
  return [...sums].map(([label, amount]) => `${label} ${formatMoney(amount, currency)}`).join(" · ");
}

/**
 * What was paid, drawn once for every window that gives money back: a block for each payment, solid where
 * it goes back to the guest and hatched where it is kept. It follows the amounts while staff type.
 */
export function PaidBar({ parts, currency, goesTo, className }: {
  parts: readonly PaidPart[];
  currency: string;
  /** The ways it goes back when staff split it otherwise than it was paid. */
  goesTo?: readonly { label: string; amount: number }[];
  className?: string;
}) {
  const paid = parts.reduce((sum, part) => sum + part.amount, 0);
  if (paid <= 0) return null;
  const goes = parts.map((part) => ({ ...part, back: Math.min(Math.max(part.back, 0), part.amount) }));
  const back = goes.reduce((sum, part) => sum + part.back, 0), kept = paid - back;
  const how = sumByLabel(goes, currency), to = sumByLabel(goesTo ?? goes.map((part) => ({ label: part.to ?? part.label, amount: part.back })), currency);
  return (
    <figure className={cn("grid min-w-0 gap-2 text-sm tabular-nums", className)} data-testid="paid-bar">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="font-medium">Paid {formatMoney(paid, currency)}</span>
        <span className="text-muted-foreground">{how}</span>
      </figcaption>
      <div aria-hidden className="flex h-5 w-full gap-0.5">
        {goes.map((part) => (
          <span key={part.key} className="flex min-w-1 overflow-hidden rounded-sm border border-foreground/40" style={{ flex: `${part.amount} 1 0%` }}>
            <span className="h-full bg-foreground transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${(part.back / part.amount) * 100}%` }} />
            <span className={cn("h-full flex-1", HATCH)} />
          </span>
        ))}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1" aria-live="polite">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-3 shrink-0 rounded-xs bg-foreground" />Goes back {formatMoney(back, currency)}{back > 0 ? ` · ${to}` : ""}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className={cn("size-3 shrink-0 rounded-xs border border-foreground/40", HATCH)} />Kept {formatMoney(kept, currency)}</span>
      </p>
    </figure>
  );
}
