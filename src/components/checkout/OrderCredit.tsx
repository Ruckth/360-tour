"use client";

import { Wallet } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { formatMoney } from "@/components/admin/labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import { useCommerce, type OrderView } from "./backend";
import type { Run } from "./useOrderWrites";

/** Rows credit can't pay, as the server rules them out: stays, rooms, and top-ups or gift vouchers being sold. */
export function creditCanPay(lines: readonly { kind: string }[]) {
  return lines.length > 0 && !lines.some((line) => line.kind === "booking" || line.kind === "room" || line.kind === "voucher");
}

export type PayerCredit = { available: number; merging: boolean };

/** How much credit the bill uses: what the payer holds, at most what is due. */
export const creditToUse = (available: number, due: number) => Math.max(0, Math.min(available, due));

/**
 * Prepaid guest credit on the order (Customers Phase 4c): the payer's own credit at this branch, to
 * use before the other methods, and a top-up row for them. Shown only when credit is switched on for
 * this staff member and the order has a payer; amounts only, never an account.
 */
export function OrderCredit({ view, credit, run, use, onUseChange, disabled }: {
  view: OrderView;
  credit: PayerCredit;
  run: Run;
  use: boolean;
  onUseChange: (use: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const actions = useCommerce().useActions();
  const [adding, setAdding] = useState(false);
  const [amount, setAmount] = useState("");
  const [problem, setProblem] = useState("");
  const payable = creditCanPay(view.lines);
  const using = creditToUse(credit.available, view.totals.due);

  async function add(event: FormEvent) {
    event.preventDefault();
    const satang = parseMoneyInput(amount);
    if (!Number.isFinite(satang) || satang <= 0) return setProblem("Enter an amount in baht, for example 1000.");
    setProblem("");
    await run(async () => {
      await actions.addCreditTopUp({ orderId: view.order._id, amount: satang });
      setAdding(false);
      setAmount("");
    });
  }

  return (
    <div className="mb-3 grid gap-2 rounded-lg border border-border p-2 text-sm" data-testid="order-credit">
      {credit.merging ? (
        <p role="status" className="text-xs text-muted-foreground">Credit can be used once this guest&apos;s profile merge finishes.</p>
      ) : credit.available > 0 && payable ? (
        <label className={cn("flex min-h-11 cursor-pointer items-center gap-3", disabled && "opacity-50")}>
          <input type="checkbox" className="size-5" checked={use} disabled={disabled} onChange={(event) => onUseChange(event.target.checked)} />
          <Wallet aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">Use credit · {formatMoney(credit.available)} available</span>
          {use ? <span className="font-sans tabular-nums">{formatMoney(-using)}</span> : null}
        </label>
      ) : credit.available > 0 ? (
        <p className="text-xs text-muted-foreground">{formatMoney(credit.available)} credit available. It can&apos;t pay stays, rooms or credit top-ups.</p>
      ) : null}
      {adding ? (
        <form onSubmit={(event) => void add(event)} className="grid gap-2">
          <Label htmlFor={`${id}-topup`}>Add credit (฿)</Label>
          <div className="flex gap-2">
            <Input id={`${id}-topup`} inputMode="decimal" autoComplete="off" autoFocus className="h-11 min-w-0 flex-1" value={amount} disabled={disabled}
              aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} onChange={(event) => setAmount(event.target.value)} />
            <Button type="submit" className="min-h-11" disabled={disabled}>Add</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled} onClick={() => { setAdding(false); setProblem(""); }}>Cancel</Button>
          </div>
          {problem ? <p id={`${id}-problem`} role="alert" className="text-xs text-destructive">{problem}</p> : null}
        </form>
      ) : (
        <Button variant="link" className="h-auto min-h-11 justify-self-start p-0" disabled={disabled} onClick={() => setAdding(true)}>Add credit for this guest</Button>
      )}
    </div>
  );
}
