import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Search, Ticket } from "lucide-react";
import { lazy, Suspense, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { cn } from "@/lib/utils";
import { parseMoneyInput } from "@/lib/money-input";
import { isVoucherAmount, VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { amountInput } from "./checkout-ui";
import { useCommerceCopy } from "./commerce-copy";
import { GuestPicker, type PickedGuest } from "./GuestPicker";
import type { Run } from "./useOrderWrites";
import { withSwapOwner } from "./pay-desk-backend";

const VoucherLookup = lazy(() => import("./VoucherLookup"));

/**
 * The gift vouchers on Checkout's Packages & gifts tab: sell one (an amount on sale, or a custom one), say who it is for, and
 * check what is left on one. The voucher and its code are made when the order is paid.
 */
export default function CheckoutVouchers({ branchId, busy, run }: { branchId?: Id<"branches">; busy: boolean; run: Run }) {
  const { t, money } = useCommerceCopy();
  const id = useId();
  const sale = useQueryStatus(api.commerce.vouchers.forSale);
  const add = withSwapOwner(useMutation(api.pos.vouchers.addToOrder));
  const [chosen, setChosen] = useState<Id<"voucherTemplates"> | "custom" | null>(null);
  const [custom, setCustom] = useState("");
  const [name, setName] = useState("");
  const [guest, setGuest] = useState<PickedGuest | null>(null);
  const [checking, setChecking] = useState(false);

  if (sale.status === "pending") return <Spinner label={t("vouchers.loading")} />;
  if (sale.status === "error") return <p role="alert" className="text-sm text-destructive">{t("vouchers.loadFailed")}</p>;
  const { products, defaultDays } = sale.data;
  const product = products.find((item) => item.templateId === chosen);
  const typed = parseMoneyInput(custom) || 0;
  const amount = product?.amount ?? (chosen === "custom" && isVoucherAmount(typed) ? typed : 0);
  const limits = { min: money(VOUCHER_SALE.min), max: money(VOUCHER_SALE.max) };
  const wrong = chosen === "custom" && custom !== "" && !amount;
  const validity = (days: number | null) => days === null ? t("vouchers.noExpiry") : t("vouchers.validDays", { days });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !amount) return;
    await run((orderId, payer) => add({
      orderId, ...payer, ...(branchId ? { branchId } : {}), item: product ? { templateId: product.templateId } : { amount },
      ...(guest ? { forWhom: { customerId: guest.customerId } } : name.trim() ? { forWhom: { name: name.trim() } } : {}),
    }), () => { setChosen(null); setCustom(""); setName(""); setGuest(null); });
  }

  const choice = (value: typeof chosen, title: string, detail: string) => (
    <button key={value} type="button" aria-pressed={chosen === value} disabled={busy} onClick={() => setChosen(chosen === value ? null : value)}
      className={cn("grid min-h-[76px] content-center gap-0.5 rounded-xl border bg-card px-4 py-3 text-left transition hover:border-gold/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60", chosen === value ? "border-gold ring-1 ring-gold" : "border-border")}>
      <span className="text-[15px] font-medium [overflow-wrap:anywhere]">{title}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </button>
  );
  return (
    <section aria-label={t("kinds.vouchers")} className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold tracking-[0.2em] uppercase"><Ticket aria-hidden strokeWidth={1.5} className="size-5 text-gold-text" />{t("kinds.vouchers")}</h3>
        <Button type="button" variant="outline" className="h-11" onClick={() => setChecking(true)}><Search aria-hidden className="size-4" />{t("vouchers.checkBalance")}</Button>
      </div>
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        <div className="grid gap-2.5 @min-[34rem]:grid-cols-2 @min-[52rem]:grid-cols-3">
          {products.map((item) => choice(item.templateId, t("vouchers.presetAmount", { amount: money(item.amount) }), [item.name, validity(item.days)].join(" · ")))}
          {choice("custom", t("vouchers.customAmount"), [t("vouchers.customRange", limits), validity(defaultDays)].join(" · "))}
        </div>
        {chosen ? (
          <div className="grid gap-3 rounded-xl border bg-card p-4">
            {chosen === "custom" ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-amount`}>{t("vouchers.amount")} (฿)</Label>
                <Input id={`${id}-amount`} className="h-11 max-w-60 font-sans tabular-nums" inputMode="numeric" autoComplete="off" autoFocus disabled={busy} value={custom} onChange={(event) => setCustom(amountInput(event.target.value))}
                  aria-invalid={wrong || undefined} aria-describedby={`${id}-rule`} />
                <p id={`${id}-rule`} className={cn("text-xs", wrong ? "text-destructive" : "text-muted-foreground")}>{t("vouchers.amountRule", limits)}</p>
              </div>
            ) : null}
            <GuestPicker label={t("vouchers.forNameOptional")} hint={t("vouchers.nameHint")} name={name} onName={setName} guest={guest} onGuest={setGuest} disabled={busy} />
            <Button type="submit" className="h-auto min-h-12 whitespace-normal font-sans tabular-nums" disabled={busy || !amount}>{t("vouchers.addToOrder")}{amount ? ` · ${money(amount)}` : ""}</Button>
          </div>
        ) : null}
      </form>
      {checking ? <Suspense fallback={null}><VoucherLookup branchId={branchId} onClose={() => setChecking(false)} /></Suspense> : null}
    </section>
  );
}
