import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { nightsText } from "@/lib/admin/in-hand/nights";
import { formatMoney } from "@/shared/format";
import { parseAmount } from "../admin-bookings-shared";

/** A price agreed with an agent, as typed. Empty is the villa's own price. */
export type Agreed = { text: string; per: "night" | "stay" };

/** What the whole stay costs then; null while nothing usable is typed. */
export function agreedTotal({ text, per }: Agreed, nights: number): number | null {
  const amount = parseAmount(text);
  return amount === null || per === "night" && !nights ? null : per === "night" ? amount * nights : amount;
}

/** One box for a price agreed with an agent: per night or for the stay. Its reason fills itself. */
export function AgreedPrice({ id, value, onChange, reason, nights, currency, villaRate, disabled }: {
  id: string; value: Agreed; onChange: (next: Agreed) => void; reason: string; nights: number; currency: string;
  /** What the villa costs without it, e.g. "฿4,500/night". */
  villaRate?: string; disabled?: boolean;
}) {
  const typed = value.text.trim(), total = agreedTotal(value, nights);
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>Agreed price ({currency}) <span className="font-normal text-muted-foreground">(optional)</span></Label>
      <div className="flex min-w-0 items-center gap-2">
        <Input id={id} inputMode="decimal" autoComplete="off" className="min-w-0 flex-1" value={value.text} disabled={disabled} aria-invalid={Boolean(typed) && parseAmount(value.text) === null}
          aria-describedby={`${id}-note`} onChange={(event) => onChange({ ...value, text: event.target.value })} />
        <ToggleGroup variant="segmented" tone="subtle" className="w-fit shrink-0 p-0.5" value={value.per} onValueChange={(per) => onChange({ ...value, per: per === "night" ? "night" : "stay" })} aria-label="Agreed price for" disabled={disabled}>
          <ToggleGroupItem className="h-9! pointer-coarse:h-11!" value="night">Night</ToggleGroupItem>
          <ToggleGroupItem className="h-9! pointer-coarse:h-11!" value="stay">Stay</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p id={`${id}-note`} className="font-sans text-xs tabular-nums text-muted-foreground">
        {!typed ? `Empty: the villa’s own price${villaRate ? `, ${villaRate}` : ""}.`
          : total === null ? null
            : [value.per === "night" ? `${nightsText(nights)} = ${formatMoney(total, currency)}` : null, `Reason: ${reason}`].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}
