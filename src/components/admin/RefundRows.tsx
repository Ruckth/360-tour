import { useId, useState } from "react";
import { satangToBaht } from "convex/shared/money";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { formatMoney } from "@/shared/format";
import { MONEY_METHOD_LABELS, parseAmount, type RefundMethod } from "./admin-bookings-shared";
import { PICK_REFUND_METHOD } from "./BookingRefundSource";
import type { PaidPart } from "./PaidBar";

/** One payment that can go back: what is left of it and how it came in. */
export type RefundSource<Reference> = {
  key: string;
  /** "Cash · 12 Nov". */
  name: string;
  /** The way it was paid, as the bar names it. */
  paidBy: string;
  left: number;
  /** How it goes back unless staff change it; null when they must say. */
  method: RefundMethod | null;
  methods: readonly RefundMethod[];
  reference: Reference;
};

export type RefundRow<Reference> = { source: RefundSource<Reference>; text: string; amount: number | null; method: RefundMethod | null; problem: string | null };

/** `total` over the payments, the biggest first, never more than is left of one. */
export function spreadRefund(sources: readonly { key: string; left: number }[], total: number) {
  let rest = Math.max(0, total);
  return new Map([...sources].sort((a, b) => b.left - a.left).map(({ key, left }) => {
    const part = Math.min(left, rest);
    rest -= part;
    return [key, part];
  }));
}

/**
 * The refund as staff put it together: a row for each payment, starting at `start` spread over them and at
 * the way each was paid. An empty or zero row is not given back. `cap`: the most that may go back together.
 */
export function useRefundRows<Reference>(sources: readonly RefundSource<Reference>[], { cap, start = cap, currency, attempt }: {
  cap: number; start?: number; currency: string;
  /** This form's own key: a row sent twice is recorded once. */
  attempt: string;
}) {
  const [typed, setTyped] = useState<Record<string, { text?: string; method?: RefundMethod }>>({});
  const spread = spreadRefund(sources, Math.min(start, cap));
  const rows: RefundRow<Reference>[] = sources.map((source) => {
    const text = typed[source.key]?.text ?? String(satangToBaht(spread.get(source.key) ?? 0));
    const amount = text.trim() ? parseAmount(text) : 0;
    const picked = typed[source.key]?.method;
    return {
      source, text, amount, method: picked && source.methods.includes(picked) ? picked : source.method,
      problem: amount === null || amount < 0 ? "Enter an amount, at most 2 decimals." : amount > source.left ? `At most ${formatMoney(source.left, currency)} is left of this payment.` : null,
    };
  });
  const total = rows.reduce((sum, row) => sum + (row.problem ? 0 : row.amount ?? 0), 0);
  const problem = total > cap ? `At most ${formatMoney(cap, currency)} together.` : null;
  const given = rows.filter((row) => !row.problem && (row.amount ?? 0) > 0);
  return {
    rows, total, problem,
    edited: Object.keys(typed).length > 0,
    ready: total > 0 && !problem && rows.every((row) => !row.problem) && given.every((row) => row.method !== null),
    /** Money that went through Stripe: it goes back there, not by this form. */
    stripe: given.some((row) => row.method === "stripe"),
    parts: rows.map((row): PaidPart => ({
      key: row.source.key, label: row.source.paidBy, amount: row.source.left, back: row.problem ? 0 : row.amount ?? 0,
      to: row.method ? MONEY_METHOD_LABELS[row.method] : row.source.paidBy,
    })),
    /** What the server records, one for each payment that goes back. */
    refunds: <Common extends { reason: string; effectiveAt?: number }>(common: Common) => rows.flatMap(({ source, amount, method }, index) =>
      amount && method ? [{ ...common, amount, currency, method, idempotencyKey: `${attempt}-${index}`, ...source.reference }] : []),
    set: (key: string, change: { text?: string; method?: RefundMethod }) => setTyped((now) => ({ ...now, [key]: { ...now[key], ...change } })),
  };
}

/** An amount and a way back for each payment. */
export function RefundRows<Reference>({ id, refund, currency }: { id: string; refund: ReturnType<typeof useRefundRows<Reference>>; currency: string }) {
  const hint = useId();
  return (
    <div className="grid gap-3">
      <ul className="grid gap-3" aria-label="Give back">
        {refund.rows.map((row, index) => (
          <li key={row.source.key} className="grid min-w-0 gap-1.5">
            <p className="text-sm wrap-anywhere">{row.source.name} <span className="text-muted-foreground tabular-nums">· {formatMoney(row.source.left, currency)} left</span></p>
            <div className="grid grid-cols-2 gap-2">
              <Input id={`${id}-amount-${index}`} inputMode="decimal" value={row.text} onChange={(event) => refund.set(row.source.key, { text: event.target.value })}
                aria-label={`Give back of ${row.source.name} (${currency})`} aria-invalid={Boolean(row.problem)} aria-describedby={row.problem ? `${hint}-${index}` : undefined} className="min-h-11" />
              <SelectField id={`${id}-method-${index}`} aria-label={`How ${row.source.name} goes back`} placeholder="Given back by" value={row.method ?? ""}
                onValueChange={(method) => refund.set(row.source.key, { method: method as RefundMethod })}
                options={row.source.methods.map((method) => ({ value: method, label: MONEY_METHOD_LABELS[method] }))} className="min-h-11" />
            </div>
            {row.problem ? <p id={`${hint}-${index}`} className="text-xs text-destructive">{row.problem}</p>
              : row.method === null && (row.amount ?? 0) > 0 ? <p className="text-xs text-muted-foreground">{PICK_REFUND_METHOD}</p> : null}
          </li>
        ))}
      </ul>
      {refund.problem ? <p role="alert" className="text-xs text-destructive">{refund.problem}</p> : null}
    </div>
  );
}
