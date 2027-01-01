import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** `amount` sets the length; `value` is what is written, so the colour is never the only sign. `detail`: the row opens it. */
export type BarRow = { key: string; label: ReactNode; amount: number; value: ReactNode; note?: ReactNode; detail?: () => ReactNode };

/**
 * Amounts beside each other, one bar each, on thin lines and without a box. The longest is the whole width; an amount
 * below zero has no bar. Amounts wrap under their name rather than being cut off.
 */
export function BarList({ rows, label, open, onOpen }: { rows: readonly BarRow[]; label: string; open?: string | null; onOpen?: (key: string | null) => void }) {
  const most = Math.max(1, ...rows.map((row) => row.amount));
  return (
    <ul aria-label={label} className="divide-y divide-border">
      {rows.map((row) => {
        const shown = open === row.key;
        const words = (
          <>
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">{row.label}</span>
              <span className="ms-auto flex shrink-0 items-center gap-1 font-semibold tabular-nums text-foreground">
                {row.value}
                {row.detail ? <ChevronDown aria-hidden className={cn("size-4 text-muted-foreground", shown && "rotate-180")} /> : null}
              </span>
            </span>
            <span aria-hidden className="block h-2 rounded-full bg-muted">
              <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(0, (row.amount / most) * 100)}%` }} />
            </span>
            {row.note ? <span className="block text-xs text-muted-foreground tabular-nums">{row.note}</span> : null}
          </>
        );
        return (
          <li key={row.key}>
            {row.detail ? (
              <button type="button" aria-expanded={shown} onClick={() => onOpen?.(shown ? null : row.key)}
                className="grid min-h-11 w-full gap-1.5 rounded-md py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {words}
              </button>
            ) : <div className="grid min-h-11 gap-1.5 py-2">{words}</div>}
            {shown && row.detail ? <div className="pb-3">{row.detail()}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}
