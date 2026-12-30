import { useMutation, usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useLocale } from "use-intl";
import { Package, Plus } from "lucide-react";
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { DAY_MS, resortMidnight, resortTodayIso } from 'convex/shared/time';
import { useResortBusinessDate } from '@/shared/format/dates';
import { defaultRangeCancellation, PICKUP_WINDOW_MS, validPickupDeadline } from 'convex/shared/rangedPrice';
import { RangePickups } from "./RangePickups";
import { MAX_QTY } from "convex/shared/orderMath";
import type { CommerceAccess } from "./types";
import type { Run } from "./useOrderWrites";
import { useCommerceCopy } from "./commerce-copy";
import { useDebounced } from "@/components/admin/admin-bulk";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Spinner } from "@/components/ui/spinner";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { InlineErrorBoundary } from "./ErrorBoundary";
import type { RecountTarget } from "./CheckoutRecount";

const CheckoutRecount = lazy(() => import("./CheckoutRecount"));

type Variant = FunctionReturnType<typeof api.pos.retail.browse>["page"][number];
// A selected pickup day expires at 23:59:59 Bangkok, one second before midnight.
const PICKUP_BEFORE_MIDNIGHT_MS = 1_000;

/**
 * The products on screen stay until the next search has its answer. Another branch's never do: they are its stock.
 */
function useKeptOnScreen<Found extends { status: string }>(found: Found, branchId: string | undefined) {
  const last = useRef<{ branchId: string | undefined; found: Found }>(null);
  const waiting = found.status === "LoadingFirstPage";
  useLayoutEffect(() => { if (!waiting) last.current = { branchId, found }; });
  // eslint-disable-next-line react-hooks/refs -- reads the last commit; only the effect above writes it
  const before = last.current;
  // eslint-disable-next-line react-hooks/refs -- as above
  return waiting && before && before.branchId === branchId ? before.found : found;
}

export default function CheckoutProducts({ branches, orderBranchId, preferredBranchId, busy, run, onOpenOrder }: {
  /** Where this staff member sells products; it came with the switch that shows this tab. */
  branches: CommerceAccess["branches"];
  orderBranchId?: Id<"branches">;
  preferredBranchId?: Id<"branches">;
  busy: boolean;
  run: Run;
  onOpenOrder: (id: Id<"orders">) => Promise<boolean>;
}) {
  const { t } = useCommerceCopy();
  const firstPickupDate = useResortBusinessDate(PICKUP_BEFORE_MIDNIGHT_MS);
  const [chosen, setChosen] = useState<Id<"branches">>();
  const selected = branches.find(branch => branch.branchId === (orderBranchId ?? chosen ?? preferredBranchId)) ?? (!orderBranchId ? branches[0] : undefined);
  const branchId = selected?.branchId;
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const settled = useDebounced(typed, 200);
  // An emptied field shows everything again at once; there is nothing more to wait for.
  const query = typed ? settled : "";
  const found = usePaginatedQuery(api.pos.retail.browse, branchId ? { branchId, search: query } : "skip", { initialNumItems: 24 });
  const waiting = found.status === "LoadingFirstPage";
  const variants = useKeptOnScreen(found, branchId);
  const add = useMutation(api.pos.retail.add);
  const branchLabel = useId();
  // Quick counts are the receiver's (commerce/private/stockAuthz); asked only when a product shown needs one. A
  // lot-tracked item is counted lot by lot, which the till can't do, so it gets no button.
  const { capabilities } = useStaffAccess();
  const askToCount = !!branchId && (capabilities.operations || capabilities.stock === true) && variants.results.some(variant => variant.needsRecount && !variant.lotTracked);
  const stockRoles = useQueryStatus(api.commerce.stock.access, askToCount ? { branchId } : "skip");
  const canCount = stockRoles.data?.receiver === true;
  const [recount, setRecount] = useState<RecountTarget & { attempt: number }>();

  if (!selected) return <p role="status" className="text-sm text-muted-foreground">{orderBranchId ? t("retail.orderBranchUnavailable") : t("retail.noBranch")}</p>;

  return (
    <section aria-label={t("kinds.products")} className="grid gap-3">
      <RangePickups branchId={selected.branchId} onOpenOrder={onOpenOrder} />
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid gap-1.5">
          <Label htmlFor={branchLabel}>{t("retail.branch")}</Label>
          {orderBranchId ? <p id={branchLabel} className="flex min-h-11 items-center rounded-md border px-3 text-sm">{selected.name}</p> : (
            <SelectField id={branchLabel} className="h-11 min-h-11" value={selected.branchId} disabled={busy} onValueChange={chosen => {
              const next = branches.find(branch => branch.branchId === chosen);
              if (next) setChosen(next.branchId);
            }}
              options={branches.map(branch => ({ value: branch.branchId, label: branch.name }))}
            />
          )}
        </div>
        <div className="grid gap-1.5"><Label htmlFor={`${branchLabel}-search`}>{t("retail.search")}</Label><Input id={`${branchLabel}-search`} type="search" className="min-h-11" placeholder={t("retail.searchPlaceholder")} value={search} maxLength={120} onChange={event => setSearch(event.target.value)} /></div>
      </div>
      {variants.status === "LoadingFirstPage" ? <p role="status" className="text-sm text-muted-foreground">{t("retail.loading")}</p> : null}
      {variants.status === "Exhausted" && !variants.results.length ? <p role="status" className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">{t("retail.noResults")}</p> : null}
      <div aria-busy={waiting || typed !== query} className="grid gap-2 @min-[34rem]:grid-cols-2 @min-[60rem]:grid-cols-3">
        {variants.results.map(variant => (
          <ProductTile key={`${selected.branchId}:${variant.variantId}`} variant={variant} firstPickupDate={firstPickupDate} busy={busy}
            onRecount={canCount && variant.needsRecount && !variant.lotTracked ? () => setRecount(last => ({ branchId: selected.branchId, branchName: selected.name, variantId: variant.variantId, attempt: (last?.attempt ?? 0) + 1 })) : undefined}
            add={async (quantity, clientKey, pickupBy, acceptedLocale) =>
            await run((orderId, payerArgs) => add({ branchId: selected.branchId, orderId, ...payerArgs, variantId: variant.variantId, expectedPrice: variant.price, acceptedRange: variant.rangedPrice, acceptedLocale, pickupBy, quantity, clientKey }))} />
        ))}
      </div>
      {variants.status === "CanLoadMore" || variants.status === "LoadingMore" ? <Button type="button" variant="outline" className="min-h-11 justify-self-start" disabled={waiting || variants.status === "LoadingMore"} onClick={() => variants.loadMore(24)}>{t("retail.loadMore")}</Button> : null}
      {/* Outside the tiles' forms: a submit inside the sheet must never reach one of them. */}
      {recount ? (
        <InlineErrorBoundary key={recount.attempt} message={t("stock.recount.failed")}>
          <Suspense fallback={<Spinner label={t("stock.recount.loading")} />}>
            <CheckoutRecount branchId={recount.branchId} branchName={recount.branchName} variantId={recount.variantId} onClose={() => setRecount(undefined)} />
          </Suspense>
        </InlineErrorBoundary>
      ) : null}
    </section>
  );
}

function ProductTile({ variant, firstPickupDate, busy, onRecount, add }: { variant: Variant; firstPickupDate: string; busy: boolean; onRecount?: () => void; add(quantity: number, clientKey: string, pickupBy?: number, acceptedLocale?: string): Promise<boolean> }) {
  const { t, money } = useCommerceCopy();
  const locale = useLocale();
  const [quantity, setQuantity] = useState("1");
  const intent = useRef<{ termsKey: string; price: number; key: string } | null>(null);
  const [pickupDate, setPickupDate] = useState("");
  const range = variant.rangedPrice;
  const pickupBy = pickupDate ? resortMidnight(pickupDate) + DAY_MS - PICKUP_BEFORE_MIDNIGHT_MS : undefined;
  const windowStart = resortMidnight(firstPickupDate) - PICKUP_BEFORE_MIDNIGHT_MS;
  const lastPickupDate = resortTodayIso(windowStart + PICKUP_WINDOW_MS);
  const pickupAllowed = validPickupDeadline(pickupBy, windowStart);
  const termsKey = JSON.stringify([range?.minimum, range?.maximum, range?.deposit, range?.conditions, range?.cancellationPolicy, quantity, pickupDate, locale]);
  const [review, setReview] = useState({ termsKey, accepted: false });
  if (review.termsKey !== termsKey) setReview({ termsKey, accepted: false });
  const reviewed = review.termsKey === termsKey && review.accepted;
  const sending = useRef(false);
  const count = Number(quantity);
  const valid = Number.isSafeInteger(count) && count > 0 && count <= MAX_QTY && (!range || (reviewed && pickupAllowed));
  const name = variant.label === variant.productName ? variant.productName : `${variant.productName} · ${variant.label}`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || sending.current || !valid || (range && !validPickupDeadline(pickupBy))) return;
    sending.current = true;
    if (intent.current?.termsKey !== termsKey || intent.current.price !== variant.price) {
      intent.current = { termsKey, price: variant.price, key: crypto.randomUUID() };
    }
    try {
      if (await add(count, intent.current.key, pickupBy, range ? locale : undefined)) {
        intent.current = null;
        setQuantity("1");
        setReview({ termsKey, accepted: false });
      }
    } finally {
      sending.current = false;
    }
  }

  return (
    <form onSubmit={event => void submit(event)} className="grid min-w-0 gap-2 rounded-xl border bg-card p-3">
      <div className="flex items-start gap-2"><Package aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><p className="min-w-0 break-words text-sm font-medium">{name}</p></div>
      <p className="text-xs text-muted-foreground">{variant.sku ? `${variant.sku} · ` : ""}{t("retail.onHand", { count: variant.onHand })}{variant.needsRecount ? <>{" · "}{onRecount
        ? <button type="button" aria-label={`${t("stock.states.needsRecount")}: ${name}`} className="-my-3.5 inline-flex min-h-11 items-center font-semibold text-foreground underline underline-offset-2" onClick={onRecount}>{t("stock.states.needsRecount")}</button>
        : t("stock.states.needsRecount")}</> : null}</p>
      <p className="text-sm font-medium tabular-nums">{range ? money(range.minimum) + "–" + money(range.maximum) : money(variant.price)}</p>
      {range && <div className="grid gap-2 rounded-md border p-3 text-sm">
        <p><b>{t("range.conditions")}</b><br />{range.conditions}</p>
        <p><b>{t("range.cancellation")}</b><br />{range.cancellationPolicy?.trim() || defaultRangeCancellation(locale)}</p>
        {Number.isSafeInteger(count) && count > 0 && <>
          <p>{t("range.totalRange", { minimum: money(range.minimum * count), maximum: money(range.maximum * count) })}</p>
          <p className="font-semibold">{t("range.dueNow", { unit: money(range.deposit), quantity: count, total: money(range.deposit * count) })}</p>
        </>}
        <label>{t("range.deadline")}<Input type="date" required min={firstPickupDate} max={lastPickupDate} aria-invalid={!!pickupDate && !pickupAllowed} value={pickupDate} onChange={e => setPickupDate(e.target.value)} /></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={reviewed}
          onChange={e => setReview({ termsKey, accepted: e.target.checked })} />{t("range.acknowledged")}</label>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <Input type="number" min={1} max={MAX_QTY} step={1} inputMode="numeric" aria-label={t("retail.quantityFor", { name })} className="min-h-11 w-16" value={quantity} disabled={busy} onChange={event => setQuantity(event.target.value)} />
        <Button type="submit" className="min-h-11 flex-1" disabled={busy || !valid} aria-label={t("retail.addNamed", { name })}><Plus aria-hidden className="size-4" /> {t("retail.add")}</Button>
      </div>
    </form>
  );
}
