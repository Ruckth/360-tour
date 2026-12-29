import type { Id } from "convex/_generated/dataModel";
import { eligibleGoodwill } from "convex/shared/membership";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { canSpendVoucher } from "convex/shared/commerce/eligibility";
import { Gift, Wallet } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import type { CustomerId, OrderView } from "./types";
import type { Run } from "./useOrderWrites";
import { usePayActions, type usePayerCredit } from "./pay-desk-backend";

/** The order's payer's credit, as `payerCredit` reads it: whose, where, and how much. */
export type PayerCredit = NonNullable<ReturnType<typeof usePayerCredit>>;

export type TopUpTarget = { customerId: CustomerId; branchId?: Id<"branches"> };

/** How much credit the bill uses: what the payer holds, at most what is due after its gift vouchers (`first`). */
export function creditAmounts(credit: Pick<PayerCredit, "available" | "goodwill">, view: { lines: OrderView["lines"]; totals: Pick<OrderView["totals"], "due"> }, first = { total: 0, goodwill: 0 }) {
  const goodwill = Math.min(credit.goodwill, Math.max(0, eligibleGoodwill(view.lines) - first.goodwill));
  const usable = credit.available - credit.goodwill + goodwill;
  const applied = Math.min(usable, view.totals.due - first.total);
  return { usable, applied, paid: Math.max(0, applied - goodwill) };
}

/** The choice to use credit is for this order, this payer and this branch: it resets when any of them changes. */
export const creditChoiceKey = (orderId: string, credit: Pick<PayerCredit, "customerId" | "branchId">) => `${orderId}:${credit.customerId}:${credit.branchId}`;

/**
 * Use the payer's prepaid credit first (Customers Phase 4c): shown only when the bill has rows credit
 * can pay and the payer holds credit at this branch. Amounts only, never an account.
 */
export function UseCredit({ view, credit, first, blocked, use, onUseChange, disabled }: {
  view: OrderView;
  credit: PayerCredit;
  /** What gift vouchers already pay. */
  first?: { total: number; goodwill: number };
  /** Why credit can't be added beside the vouchers on the bill. */
  blocked?: ReactNode;
  use: boolean;
  onUseChange: (use: boolean) => void;
  disabled?: boolean;
}) {
  if (credit.merging) return <p role="status" className="mb-2 text-xs text-muted-foreground">Credit can be used once this guest&apos;s profile merge finishes.</p>;
  if (credit.available <= 0 || view.totals.due <= 0) return null;
  if (!canSpendVoucher(view.lines, view.order.bookingId)) {
    const reason = view.order.bookingId ? "This bill is linked to a stay."
      : view.lines.some(line => line.kind === "stay_addon") ? "Credit can't pay for stay add-ons."
      : view.lines.every(line => line.coverage) ? "Sessions cover every item on this bill."
      : "Credit can't pay for stays, rooms, gift vouchers or credit top-ups.";
    return <p className="mb-2 text-xs text-muted-foreground">{formatMoney(credit.available)} credit available. {reason}</p>;
  }
  if (first && first.total >= view.totals.due) return null;
  if (blocked) return <p className="mb-2 text-xs text-muted-foreground">{blocked}</p>;
  const { applied, usable } = creditAmounts(credit, view, first);
  if (!applied) return <p className="mb-2 text-xs text-muted-foreground">Goodwill credit is available for other items on the bill.</p>;
  return (
    // The row wraps: with a large amount or enlarged text the applied amount takes its own line.
    <label data-testid="use-credit" className={cn("mb-2 flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-2 py-1.5 text-sm", disabled && "opacity-50")}>
      <input type="checkbox" className="size-5" checked={use} disabled={disabled} onChange={(event) => onUseChange(event.target.checked)} />
      <Wallet aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 grow basis-36">Use credit · <span className="tabular-nums">{formatMoney(usable)}</span> available</span>
      {use ? <span className="ml-auto font-sans tabular-nums">−{formatMoney(applied)}</span> : null}
    </label>
  );
}

/**
 * The guest's own invite rewards, offered like Use credit and never used by themselves. `reward`: what this bill could
 * take of them (`available`) and what it takes now (`used`).
 */
export function UseReward({ view, reward, use, onUseChange, disabled }: {
  view: OrderView;
  reward: { available: number; used: number; endsAt: number | null };
  use: boolean;
  onUseChange: (use: boolean) => void;
  disabled?: boolean;
}) {
  if (reward.available <= 0 || view.totals.due <= 0 || !eligibleGoodwill(view.lines)) return null;
  return (
    <label data-testid="use-reward" className={cn("mb-2 flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-2 py-1.5 text-sm", disabled && "opacity-50")}>
      <input type="checkbox" className="size-5" checked={use} disabled={disabled} onChange={(event) => onUseChange(event.target.checked)} />
      <Gift aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 grow basis-36">Use invite credit · <span className="tabular-nums">{formatMoney(reward.available)}</span> available
        {reward.endsAt === null ? null : <span className="block text-xs text-muted-foreground">Until {staffDate(lastUsableAt(reward.endsAt))}</span>}</span>
      {use && reward.used ? <span className="ml-auto font-sans tabular-nums">−{formatMoney(reward.used)}</span> : null}
    </label>
  );
}

/**
 * A credit top-up row for the order's payer (Customers Phase 4c): offered whenever a payer is linked
 * and credit is switched on for this staff member, an empty order included.
 */
export function AddCredit({ customerId, branchId, run, disabled, initiallyOpen = false, className }: TopUpTarget & {
  run: Run; disabled?: boolean; initiallyOpen?: boolean; className?: string;
}) {
  const id = useId();
  const actions = usePayActions();
  const [adding, setAdding] = useState(initiallyOpen);
  const submitting = useRef(false);
  const [amount, setAmount] = useState("");
  const [problem, setProblem] = useState("");

  async function add(event: FormEvent) {
    event.preventDefault();
    if (disabled || submitting.current) return;
    const satang = parseMoneyInput(amount);
    if (!Number.isFinite(satang) || satang <= 0) return setProblem("Enter an amount in baht, for example 1000.");
    setProblem("");
    submitting.current = true;
    try {
      await run((orderId) => actions.addCreditTopUp({ orderId, customerId, branchId, amount: satang }), () => {
        setAdding(false);
        setAmount("");
      });
    } finally {
      submitting.current = false;
    }
  }

  if (!adding) {
    return <Button variant="link" className={cn("h-auto min-h-11 p-0", className)} disabled={disabled} onClick={() => setAdding(true)}>Add credit for this guest</Button>;
  }
  return (
    <form onSubmit={(event) => void add(event)} className={cn("grid gap-2 text-left", className)} data-testid="add-credit">
      <Label htmlFor={`${id}-topup`}>Add credit (฿)</Label>
      <div className="flex gap-2">
        <Input id={`${id}-topup`} inputMode="decimal" autoComplete="off" autoFocus className="h-11 min-w-0 flex-1" value={amount} disabled={disabled}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} onChange={(event) => setAmount(event.target.value)} />
        <Button type="submit" className="min-h-11" disabled={disabled}>Add</Button>
        <Button type="button" variant="ghost" className="min-h-11" disabled={disabled} onClick={() => { setAdding(false); setAmount(""); setProblem(""); }}>Cancel</Button>
      </div>
      {problem ? <p id={`${id}-problem`} role="alert" className="text-xs text-destructive">{problem}</p> : null}
    </form>
  );
}
