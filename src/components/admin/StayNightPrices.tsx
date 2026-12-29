import { satangToBaht } from "convex/shared/money";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import type { BookingEditQuote } from "./booking-edit-price";

const nightWord = (count: number) => `${count} ${count === 1 ? "night" : "nights"}`;
/** One block a night up to two weeks; a longer stay shows each run of nights as one bar of its length. */
const MAX_BLOCKS = 14;

/** Which nights keep their price and which are new, under a new total. Nothing when every night simply costs today's rate. */
export function StayNightPrices({ nights, currency }: { nights: BookingEditQuote["nights"]; currency: string }) {
  if (!nights) return null;
  const { groups, rateNow } = nights;
  const each = (group: (typeof groups)[number]) => Math.round(group.total / group.nights);
  const kept = groups.filter((group) => !group.added);
  const keptDiffers = kept.some((group) => each(group) !== rateNow);
  if (groups.length < 2 && !keptDiffers) return null;
  const total = groups.reduce((sum, group) => sum + group.nights, 0);
  return (
    <div className="mt-2 grid gap-1.5" data-testid="stay-night-prices">
      <div aria-hidden className="flex gap-1">
        {groups.flatMap((group, index) => Array.from({ length: total <= MAX_BLOCKS ? group.nights : 1 }, (_, night) => (
          <span key={`${index}:${night}`} style={{ flexGrow: total <= MAX_BLOCKS ? 1 : group.nights }} className={cn("h-2.5 basis-0 rounded-sm", group.added ? "bg-emerald-600 dark:bg-emerald-400" : "bg-muted-foreground/40")} />
        )))}
      </div>
      <ul className="grid gap-0.5 tabular-nums">
        {groups.map((group, index) => (
          <li key={index} className="flex items-center gap-2">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", group.added ? "bg-emerald-600 dark:bg-emerald-400" : "bg-muted-foreground/40")} />
            <span>{group.nights} {group.added ? "new" : "booked"} {group.nights === 1 ? "night" : "nights"} at {formatMoney(each(group), currency)}</span>
          </li>
        ))}
      </ul>
      {keptDiffers ? <p className="text-muted-foreground">The rate is now {formatMoney(rateNow, currency)} a night.</p> : null}
    </div>
  );
}

export type NightChoice = "change" | "keep";

/** The agreed price of the nights added or taken off, for a stay sold at `total` for `nights`. */
export function agreedNightsPrice(total: number, nights: number, changed: number) {
  return nights > 0 ? Math.round((total * Math.abs(changed)) / nights) : 0;
}

/** Asked beside the dates when a stay with a custom price gets longer or shorter: what the nights are worth, or the same total. */
export function CustomNightsChoice({ changed, base, currency, choice, onChoice, amount, onAmount, invalid, villaRate, disabled }: {
  /** Nights added, or taken off when negative. */
  changed: number;
  /** The stay's custom total before the change. */
  base: number;
  currency: string;
  choice: NightChoice;
  onChoice: (choice: NightChoice) => void;
  amount: string;
  onAmount: (text: string) => void;
  invalid: boolean;
  /** One night at the villa's rate now, to compare with. */
  villaRate?: number;
  disabled?: boolean;
}) {
  const added = changed > 0, count = Math.abs(changed);
  const label = added ? `Add ${nightWord(count)} (${currency})` : `Take off ${nightWord(count)} (${currency})`;
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-1 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">{added ? `What ${count === 1 ? "does the extra night" : `do the ${count} extra nights`} cost?` : `The stay is ${nightWord(count)} shorter. The price?`}</legend>
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
        <label className="flex min-h-11 flex-1 items-center gap-3 text-sm whitespace-nowrap">
          <input type="radio" name="custom-nights" checked={choice === "change"} onChange={() => onChoice("change")} className="size-4 shrink-0" />
          {label}
        </label>
        <Input
          aria-label={label}
          inputMode="decimal"
          className="w-32 tabular-nums"
          value={amount}
          onFocus={() => onChoice("change")}
          onChange={(event) => onAmount(event.target.value)}
          aria-invalid={invalid || undefined}
        />
      </div>
      {villaRate ? <p className="ps-7 text-xs text-muted-foreground">Agreed price per night. The villa rate now is {formatMoney(villaRate, currency)} a night.</p> : null}
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="radio" name="custom-nights" checked={choice === "keep"} onChange={() => onChoice("keep")} className="size-4 shrink-0" />
        Keep {formatMoney(base, currency)} for the whole stay
      </label>
    </fieldset>
  );
}

export const amountText = (satang: number) => String(satangToBaht(satang));
