import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Card } from "./card";
import { InfoTip } from "./info-tip";

/** A metric surface: short label, explanation on demand, value and one-line hint. */
export function Stat({ label, value, info, hint, hero = false, children, className, ...props }: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  label: string;
  value: ReactNode;
  info: ReactNode;
  hint?: string;
  hero?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card data-slot="stat" className={cn("grid min-w-0 content-start gap-2 p-4 sm:p-5", className)} {...props}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>{label}</span>
        <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip>
      </div>
      <p className={cn("font-sans text-2xl leading-tight font-semibold tabular-nums tracking-tight", hero && "text-4xl")}>{value}</p>
      {hint ? <p className="text-balance text-xs text-muted-foreground" title={hint}>{hint}</p> : null}
      {children}
    </Card>
  );
}

export type StatStripItem = {
  label: string;
  value: ReactNode;
  hint?: string;
  /** Explanation behind ⓘ, as on Stat. */
  info?: ReactNode;
  /** Names the ⓘ button; defaults to "About <label>". */
  infoLabel?: string;
};

/**
 * The Stat variant for several numbers on one surface: one hairline-split strip instead of a card each.
 * Side by side once the strip itself is `@sm` wide; label-and-value rows when it is narrower (a phone,
 * a side column), or always with `rows`, for amounts too long for a third of the page. `plain` leaves the box
 * out and keeps the lines between. A description list, so each value is read with its label.
 */
export function StatStrip({ items, rows = false, plain = false, className }: { items: StatStripItem[]; rows?: boolean; plain?: boolean; className?: string }) {
  return (
    <div data-slot="stat-strip" className={cn(!rows && "@container", className)}>
      <dl
        className={cn("grid divide-y divide-border @sm:grid-cols-[repeat(var(--stat-count),minmax(0,1fr))] @sm:divide-x @sm:divide-y-0", !plain && "rounded-lg border border-border bg-card")}
        style={{ "--stat-count": items.length } as CSSProperties}
      >
        {items.map((item) => (
          <div key={item.label} className={cn("flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 px-3 py-2 @sm:block", plain && "px-0 @sm:px-3 @sm:first:ps-0")}>
            <dt className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <span className="min-w-0 @sm:truncate">{item.label}</span>
              {item.info ? <InfoTip label={item.infoLabel ?? `About ${item.label.toLowerCase()}`}>{item.info}</InfoTip> : null}
            </dt>
            <dd className="text-lg font-semibold leading-tight tabular-nums">{item.value}</dd>
            {item.hint ? <dd className="basis-full truncate text-[0.6875rem] text-muted-foreground" title={item.hint}>{item.hint}</dd> : null}
          </div>
        ))}
      </dl>
    </div>
  );
}
