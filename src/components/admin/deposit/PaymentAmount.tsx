import { satangToBaht } from "convex/shared/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import { depositOffers } from "./deposit-amount";

/** What the guest paid: everything they owe until staff say less. 30% and 50% fill the box; tapped again, it is everything once more. */
export function PaymentAmount({ value, onChange, total, owed, amount, problem, currency }: {
  value: string; onChange: (text: string) => void; total: number; owed: number; amount: number | null; problem: string | null; currency: string;
}) {
  const offers = depositOffers(total, owed);
  return (
    <div className="grid gap-2">
      <Label htmlFor="pay-amount">Amount ({currency})</Label>
      <div className="flex items-center gap-1">
        <Input id="pay-amount" inputMode="decimal" autoComplete="off" className="min-w-0 flex-1 tabular-nums" value={value} onChange={(event) => onChange(event.target.value)}
          onFocus={(event) => event.target.select()} aria-invalid={Boolean(problem)} aria-describedby={problem ? "pay-amount-problem" : undefined} />
        {offers.map((offer) => {
          const on = amount === offer.amount;
          return (
            <Button key={offer.share} type="button" variant="ghost" className={cn("min-h-11 shrink-0 px-3 tabular-nums", on && "bg-muted")} aria-pressed={on}
              aria-label={`${offer.share}% of the price, ${formatMoney(offer.amount, currency)}`} onClick={() => onChange(String(satangToBaht(on ? owed : offer.amount)))}>
              {offer.share}%
            </Button>
          );
        })}
      </div>
      {problem ? <p id="pay-amount-problem" role="alert" className="text-xs text-destructive">{problem}</p> : null}
    </div>
  );
}
