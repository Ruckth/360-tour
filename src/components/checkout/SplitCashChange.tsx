"use client";
import { roundMoney, type TenderMethod } from "convex/shared/orderMath";
import { formatMoney } from "@/components/admin/labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { cashNotes } from "./checkout-ui";

/**
 * The notes a split's cash part can be paid with: the ones a guest is likely to hand over for
 * `amount`, and none for another method or an empty part.
 */
export function splitCashNotes(method: TenderMethod, amount: number): number[] {
  return method === "cash" && amount > 0 ? cashNotes(amount) : [];
}

/** A chosen note survives only while it is still one of the part's notes (cash, above the amount). */
export function keptNote(method: TenderMethod, amount: number, handed: number | undefined): number | undefined {
  return handed !== undefined && splitCashNotes(method, amount).includes(handed) ? handed : undefined;
}

/**
 * A split cash part's "Handed over" notes and the change to give back. The change is a calculator
 * value for the till: it shows only once the split is valid, and it is never sent or printed.
 * The status region stays mounted (visually hidden while empty) so its first value is announced.
 */
export function SplitCashChange({
  part,
  method,
  amount,
  handed,
  valid,
  onHanded,
}: {
  /** The part's number, from 1. */
  part: number;
  method: TenderMethod;
  amount: number;
  handed: number | undefined;
  /** Every part has an amount and together they cover the bill exactly. */
  valid: boolean;
  onHanded: (note: number | undefined) => void;
}) {
  const notes = splitCashNotes(method, amount);
  const change = valid && handed !== undefined && handed > amount ? roundMoney(handed - amount) : 0;
  const status = (
    // Two short lines beside the notes, inside their height, so the part doesn't grow.
    <output role="status" data-testid={`split-change-${part}`}
      className={cn("min-w-0 grow basis-28 text-right font-sans text-sm leading-tight font-semibold tabular-nums text-emerald-800 dark:text-emerald-300", !change && "sr-only")}>
      {change ? <>Give change {formatMoney(change)}<span className="block text-[11px] font-normal"> (not printed on receipt)</span></> : ""}
    </output>
  );
  if (!notes.length) return status;
  return (
    <div className="col-span-2 row-start-4 flex min-w-0 flex-wrap items-center gap-2 @min-[18rem]:col-span-3 @min-[18rem]:row-start-3">
      <div role="group" aria-label={`Notes handed over for payment ${part}`} className="flex min-w-0 flex-wrap items-center gap-2">
        <span aria-hidden className="text-xs text-muted-foreground">Handed over</span>
        {notes.map((note) => (
          <Button key={note} variant="outline" aria-pressed={handed === note} className="h-11 px-3 font-sans tabular-nums aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:bg-foreground/5"
            onClick={() => onHanded(handed === note ? undefined : note)}>{formatMoney(note)}</Button>
        ))}
      </div>
      {status}
    </div>
  );
}
