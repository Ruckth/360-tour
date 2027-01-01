import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { X } from "lucide-react";
import { useDeferredValue, useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { useCommerceCopy } from "./commerce-copy";
import { CustomerLabel } from "./customer-label";
import type { CustomerId } from "./types";

export type PickedGuest = { customerId: CustomerId; name: string };

const SHOWN = 5;

/** A guest on file, found by name, phone or email: a field, the matches under it, and the one chosen in its place. */
export function GuestPicker({ label, hint, name, onName, guest, onGuest, disabled }: {
  label: string; hint?: string; name: string; onName: (name: string) => void; guest: PickedGuest | null; onGuest: (guest: PickedGuest | null) => void; disabled: boolean;
}) {
  const { t } = useCommerceCopy();
  const id = useId();
  const search = useDeferredValue(name.trim());
  const found = useQuery(api.pos.customers.searchCustomers, !guest && search.length >= 2 ? { query: search } : "skip");
  if (guest) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-gold/40 bg-gold/5 pl-3">
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{t("vouchers.forName", { name: guest.name })}</span>
        <Button type="button" size="icon" variant="ghost" className="size-11 shrink-0" disabled={disabled} aria-label={t("vouchers.takeOff")} onClick={() => onGuest(null)}><X aria-hidden className="size-4" /></Button>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-name`}>{label}</Label>
      <Input id={`${id}-name`} className="h-11" autoComplete="off" maxLength={VOUCHER_SALE.nameMax} disabled={disabled} value={name} onChange={(event) => onName(event.target.value)} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
      {found?.length ? (
        <ul className="grid gap-1" aria-label={label}>
          {found.slice(0, SHOWN).map((customer) => (
            <li key={customer._id}>
              <button type="button" disabled={disabled} aria-label={t("vouchers.chooseGuest", { name: customer.name })} onClick={() => { onGuest({ customerId: customer._id, name: customer.name }); onName(""); }}
                className="min-h-11 w-full rounded-lg px-3 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><CustomerLabel customer={customer} /></button>
            </li>
          ))}
        </ul>
      ) : null}
      {found && found.length > SHOWN ? <p role="status" className="text-xs text-muted-foreground">{t("vouchers.moreMatches")}</p> : null}
    </div>
  );
}
