import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Package } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useCatchFocus } from "@/components/ui/hold-button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useCommerceCopy } from "./commerce-copy";
import { GuestPicker, type PickedGuest } from "./GuestPicker";
import { withSwapOwner } from "./pay-desk-backend";
import type { CommerceAccess, CommerceCopy } from "./types";
import type { Run } from "./useOrderWrites";

type Offer = FunctionReturnType<typeof api.pos.packages.forSale>[number];
type Part = Offer["parts"][number];

/** "5 × Thai massage · 60 min", "Spa robe ×2", "฿500 voucher value". */
function partText(part: Part, { t, money }: CommerceCopy) {
  if (part.kind === "voucher") return t("packages.contentsVoucher", { amount: money(part.faceValue) });
  if (part.kind === "session") {
    return [t("packages.contentsSessions", { count: part.units, service: part.services.join(" / ") }), part.durationMins?.map((minutes) => t("packages.minutes", { count: minutes })).join(" / ")].filter(Boolean).join(" · ");
  }
  return part.units > 1 ? `${part.label} ×${part.units}` : part.label;
}

/** The packages on sale: pick one, choose its open products, and add it for the guest who will use it. */
export default function CheckoutPackages({ canSell, branchId, busy, run, guest, order }: {
  canSell: CommerceAccess["canSell"]; branchId?: Id<"branches">; busy: boolean; run: Run; guest: string | null; order: { bookingId?: Id<"bookings"> } | null;
}) {
  const copy = useCommerceCopy();
  const { t, money } = copy;
  const sale = useQueryStatus(api.pos.packages.forSale);
  const [chosen, setChosen] = useState<Id<"packages"> | null>(null);
  // The form is gone once the package is on the bill: the keyboard goes on from the list.
  const [added, setAdded] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useCatchFocus(heading, added);
  if (sale.status === "pending") return <Spinner label={t("packages.loading")} />;
  if (sale.status === "error") return <p role="alert" className="text-sm text-destructive">{t("packages.loadFailed")}</p>;
  const offers = sale.data.filter((offer) => canSell[offer.switch]);
  const offer = offers.find((item) => item.packageId === chosen);
  return (
    <section aria-label={t("kinds.packages")} className="grid gap-4" data-testid="checkout-packages">
      <h3 ref={heading} tabIndex={-1} className="flex items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring gap-2 text-xs font-semibold tracking-[0.2em] uppercase"><Package aria-hidden strokeWidth={1.5} className="size-5 text-gold-text" />{t("kinds.packages")}</h3>
      {offers.length ? (
        <div className="grid gap-2.5 @min-[34rem]:grid-cols-2">
          {offers.map((item) => (
            <button key={item.packageId} type="button" aria-pressed={chosen === item.packageId} disabled={busy} onClick={() => setChosen(chosen === item.packageId ? null : item.packageId)}
              className={cn("grid min-h-[76px] content-start gap-0.5 rounded-xl border bg-card px-4 py-3 text-left transition hover:border-gold/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60", chosen === item.packageId ? "border-gold ring-1 ring-gold" : "border-border")}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 text-[15px] font-medium [overflow-wrap:anywhere]">{item.name}</span>
                <span className="font-sans text-[15px] font-semibold tabular-nums">{money(item.price)}</span>
              </span>
              {item.parts.map((part) => <span key={part.contentKey} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{partText(part, copy)}</span>)}
              <span className="text-xs text-muted-foreground">{t("vouchers.validDays", { days: item.days })}</span>
            </button>
          ))}
        </div>
      ) : <p className="text-sm text-muted-foreground">{t("packages.noneOnSale")}</p>}
      {/* Another version of the package starts its form again: what the guest chose may be gone. */}
      {offer ? <SellPackage key={offer.versionId} offer={offer} branchId={branchId} busy={busy} run={run} guest={guest} stay={Boolean(order?.bookingId)} onDone={() => { setChosen(null); setAdded(added + 1); }} /> : null}
    </section>
  );
}

function SellPackage({ offer, branchId, busy, run, guest, stay, onDone }: { offer: Offer; branchId?: Id<"branches">; busy: boolean; run: Run; guest: string | null; stay: boolean; onDone: () => void }) {
  const { t, money } = useCommerceCopy();
  const id = useId();
  const add = withSwapOwner(useMutation(api.pos.packages.addToOrder));
  const link = withSwapOwner(useMutation(api.pos.commands.linkCustomer.linkCustomer));
  const open = offer.parts.filter((part) => part.kind === "chooseProduct");
  const [choices, setChoices] = useState<Record<string, Id<"productVariants">>>({});
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<PickedGuest | null>(null);
  const ready = !stay && (guest !== null || picked !== null) && open.every((part) => choices[part.contentKey]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    await run(async (orderId, payer) => {
      // The sessions belong to the bill's guest, so a bill without one gets them first.
      if (orderId && !guest && picked) await link({ orderId, customerId: picked.customerId });
      return await add({
        orderId, ...payer, ...(!orderId && !guest && picked ? { customerId: picked.customerId } : {}), ...(branchId ? { branchId } : {}),
        packageId: offer.packageId, versionId: offer.versionId, choices: open.map((part) => ({ contentKey: part.contentKey, variantId: choices[part.contentKey] })),
      });
    }, onDone);
  }

  return (
    <form onSubmit={(event) => void submit(event)} aria-label={offer.name} className="grid gap-4 rounded-xl border bg-card p-4">
      {open.map((part) => (
        <fieldset key={part.contentKey} className="grid gap-2" disabled={busy}>
          <legend id={`${id}-${part.contentKey}`} className="mb-1.5 text-sm font-medium">{t("packages.chooseVariant", { product: part.units > 1 ? `${part.label} ×${part.units}` : part.label })}</legend>
          <div className="flex flex-wrap gap-2">
            {part.variants.map((variant) => (
              <Button key={variant.variantId} type="button" variant={choices[part.contentKey] === variant.variantId ? "default" : "outline"} className="h-auto min-h-11 whitespace-normal" aria-pressed={choices[part.contentKey] === variant.variantId}
                onClick={() => setChoices({ ...choices, [part.contentKey]: variant.variantId })}>{variant.label}</Button>
            ))}
          </div>
        </fieldset>
      ))}
      {stay ? <p role="status" className="text-sm">{t("refusals.packageNotAllowed")}</p>
        : guest !== null ? <p className="text-sm font-medium [overflow-wrap:anywhere]">{t("vouchers.forName", { name: guest })}</p>
        : <GuestPicker label={t("packages.whoFor")} hint={t("packages.guestHint")} name={search} onName={setSearch} guest={picked} onGuest={setPicked} disabled={busy} />}
      <Button type="submit" className="h-auto min-h-12 whitespace-normal font-sans tabular-nums" disabled={busy || !ready}>{t("vouchers.addToOrder")} · {money(offer.price)}</Button>
    </form>
  );
}
