import type { Id } from "convex/_generated/dataModel";
import { formatMoney } from "@/shared/format";

export type AddOnChoice = { id: Id<"serviceAddOns">; name: string; minutes: number; price: number; note?: string };

/** "Hot stones · +15 min · ฿400", or "Aroma oil upgrade · ฿200" when it adds no time. */
export function addOnLine(addOn: Pick<AddOnChoice, "name" | "minutes" | "price">, currency: string) {
  return [addOn.name, addOn.minutes ? `+${addOn.minutes} min` : null, formatMoney(addOn.price, currency)].filter(Boolean).join(" · ");
}

/** Spa add-ons to tick, one of each (C4). Used by New appointment and Change add-ons. */
export function AddOnChecklist({
  choices,
  value,
  currency,
  onChange,
  disabled,
}: {
  choices: readonly AddOnChoice[];
  value: readonly Id<"serviceAddOns">[];
  currency: string;
  onChange: (ids: Id<"serviceAddOns">[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="grid min-w-0 gap-1" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">Add-ons</legend>
      {choices.map((addOn) => (
        <label key={addOn.id} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            checked={value.includes(addOn.id)}
            onChange={(event) => onChange(event.target.checked
              ? choices.filter((choice) => choice.id === addOn.id || value.includes(choice.id)).map((choice) => choice.id)
              : value.filter((id) => id !== addOn.id))}
          />
          <span className="min-w-0 break-words">
            {addOnLine(addOn, currency)}
            {addOn.note ? <span className="block text-xs text-muted-foreground">{addOn.note}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
