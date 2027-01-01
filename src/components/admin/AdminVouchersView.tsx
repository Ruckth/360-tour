import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { isVoucherAmount, isVoucherDays, VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { PlusIcon, Search } from "lucide-react";
import { lazy, Suspense, useId, useRef, useState, type FormEvent } from "react";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { adminSettingsTabPath } from "@/components/admin/admin-routes";
import { PackagesCard } from "@/components/admin/packages/PackagesCard";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { StillOwed } from "@/components/admin/StillOwed";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { useCatchFocus } from "@/components/ui/hold-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InfoTip, escapeClosesInfoTipFirst } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { parseMoneyInput } from "@/lib/money-input";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

const VoucherLookup = lazy(() => import("@/components/checkout/VoucherLookup"));
const History = lazy(() => import("@/components/checkout/EditHistory").then((module) => ({ default: module.HistoryList })));
const SoldList = lazy(() => import("@/components/admin/SoldList"));

type Products = FunctionReturnType<typeof api.commerce.vouchers.products>;
type Product = Products["products"][number];
const DAYS = [90, 180, 365] as const;
const LIMITS = `${formatMoney(VOUCHER_SALE.min)} to ${formatMoney(VOUCHER_SALE.max)}`;

/**
 * Staff bookings › Packages & vouchers: the packages and gift vouchers Checkout offers, a voucher looked up by its code, what
 * guests paid for and can still use, and what they never used. Making them works while selling is off.
 */
export function AdminVouchersView() {
  const branchId = useAdminBranch().current?.id;
  const list = useQueryStatus(api.commerce.vouchers.products);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [finding, setFinding] = useState(false);
  const [notice, setNotice] = useState("");
  const saved = useRef<HTMLParagraphElement>(null);
  useCatchFocus(saved, notice);
  const packages = useQueryStatus(api.commerce.packages.packages);

  if (list.status === "pending") return <Spinner label="Loading vouchers" />;
  if (list.status === "error") return <p role="alert" className="text-sm text-destructive">Vouchers didn&apos;t load. Check the connection and try again.</p>;
  const { products, selling, canTurnOn, defaultDays } = list.data;
  const add = <Button variant="ghost" className="h-11" onClick={() => { setEditing("new"); setNotice(""); }}><PlusIcon aria-hidden className="size-4" />Add voucher</Button>;
  return (
    <div className="grid gap-6" data-testid="vouchers-page">
      {/* First: finding one a guest asks about is the everyday job here. */}
      <InlineErrorBoundary message="What was sold didn't load. Check the connection, or ask the owner whether your access includes amounts.">
        <Suspense fallback={<Spinner label="Loading what was sold" />}><SoldList /></Suspense>
      </InlineErrorBoundary>
      {packages.status === "success" ? <PackagesCard list={packages.data} /> : packages.status === "pending" ? <Spinner label="Loading packages" />
        : <p role="alert" className="text-sm text-destructive">Packages didn&apos;t load. Check the connection and try again.</p>}
      {selling === "everyone" ? null : (
        <p data-testid="vouchers-selling" className="border-l-2 border-border bg-muted/40 px-3 py-2 text-sm">
          {selling === "off" ? "Selling is off: Checkout shows no gift vouchers yet." : "Only managers and the owner can sell gift vouchers now."}{" "}
          {canTurnOn ? <>Change it in <Link href={adminSettingsTabPath("checkoutRules")} className="font-medium underline underline-offset-2">Checkout rules</Link>.</>
            : <>The owner changes this in <Link href={adminSettingsTabPath("checkoutRules")} className="font-medium underline underline-offset-2">Checkout rules</Link>.</>}
        </p>
      )}
      <section aria-labelledby="vouchers-title" className="grid gap-0 border-t border-border pt-4">
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <div className="min-w-0 flex-1 basis-60">
            <h2 id="vouchers-title" className="font-semibold">Gift vouchers</h2>
            <p className="text-sm text-muted-foreground">Checkout offers these amounts. A sold voucher keeps its own amount and last day.</p>
          </div>
          <Button variant="ghost" className="h-11" onClick={() => setFinding(true)}><Search aria-hidden className="size-4" />Find a voucher</Button>
          {products.length ? add : null}
        </div>
        {notice ? <p ref={saved} tabIndex={-1} role="status" className="border-y border-border py-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">{notice}</p> : null}
        {products.length ? (
          <ul className="divide-y divide-border border-t border-border max-sm:-mx-4 max-sm:px-4">
            {products.map((product) => (
              <li key={product.templateId}>
                <button type="button" onClick={() => { setEditing(product); setNotice(""); }} aria-label={`Change ${product.name}`}
                  className="flex min-h-16 w-full flex-wrap items-center gap-x-4 gap-y-1 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block font-medium [overflow-wrap:anywhere]">{product.name}</span>
                    <span className="block text-sm text-muted-foreground">Valid for {product.days} {product.days === 1 ? "day" : "days"}</span>
                  </span>
                  <span className="text-base font-semibold tabular-nums">{formatMoney(product.amount)}</span>
                  <StatusBadge tone={product.onSale ? "success" : "muted"} label={product.onSale ? "On sale" : "Off sale"} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="grid justify-items-center gap-3 py-8 text-center">
            <p className="max-w-md text-sm text-muted-foreground">No vouchers yet. Add the amounts you sell most. Checkout can also sell any whole amount from {LIMITS}.</p>
            {add}
          </div>
        )}
      </section>
      <StillOwed />
      <ExpiredUnused keepsPackages={packages.status === "success" ? packages.data.keepsExpiredValue : null} />
      {editing ? <ProductDialog product={editing === "new" ? null : editing} defaultDays={defaultDays} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice(message); }} /> : null}
      {finding ? <Suspense fallback={null}><VoucherLookup branchId={branchId} onClose={() => setFinding(false)} /></Suspense> : null}
    </div>
  );
}

/** What guests paid for vouchers and never used, by the month the voucher ended. */
function ExpiredUnused({ keepsPackages }: { keepsPackages: boolean | null }) {
  const read = useQueryStatus(api.pos.vouchers.expiredUnused);
  if (read.status !== "success") return null;
  const { thisMonth, lastMonth } = read.data;
  const month = ({ paid, count, more }: typeof thisMonth) => `${more ? "At least " : ""}${formatMoney(paid)} · ${count} ${count === 1 ? "voucher" : "vouchers"}`;
  return (
    <section aria-labelledby="expired-title" className="grid gap-2 border-t border-border pt-4" data-testid="vouchers-expired">
      <h2 id="expired-title" className="flex items-center gap-1.5 font-semibold">Expired, unused
        <InfoTip label="About expired vouchers">Money guests paid for vouchers and didn&apos;t use by the last day, in the month of that day. It stays counted when a voucher is brought back. No VAT is recorded for it. Goodwill isn&apos;t counted.</InfoTip>
      </h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">This month</dt><dd className="text-base font-medium tabular-nums">{month(thisMonth)}</dd></div>
        <div><dt className="text-muted-foreground">Last month</dt><dd className="text-base font-medium tabular-nums">{month(lastMonth)}</dd></div>
      </dl>
      {/* A package's money isn't lost at its last day, so it has no place in the figures above (docs/commerce/packages.md). */}
      {keepsPackages === null ? null : <p className="text-sm text-muted-foreground" data-testid="packages-expired">{keepsPackages
        ? "Packages aren't counted here. Unused sessions keep their money after the last day: open the guest's page to refund or extend them."
        : "Packages aren't counted here. Under the rules you sell with now, unused sessions end with the package and can't be refunded."}</p>}
    </section>
  );
}

function ProductDialog({ product, defaultDays, onClose, onSaved }: { product: Product | null; defaultDays: number | null; onClose: () => void; onSaved: (message: string) => void }) {
  const id = useId();
  const save = useMutation(api.commerce.vouchers.saveProduct);
  const [name, setName] = useState(product?.name ?? "");
  const [amount, setAmount] = useState(product ? String(product.amount / 100) : "");
  const [days, setDays] = useState(String(product?.days ?? defaultDays ?? 365));
  const [onSale, setOnSale] = useState(product?.onSale ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const satang = parseMoneyInput(amount) || 0;
  const wrongAmount = amount !== "" && !isVoucherAmount(satang);
  const wrongDays = days !== "" && !isVoucherDays(Number(days));
  const ready = name.trim() && isVoucherAmount(satang) && isVoucherDays(Number(days));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !ready) return;
    setSaving(true);
    setError("");
    try {
      await save({ ...(product ? { templateId: product.templateId, expectedRevision: product.revision } : {}), name: name.trim(), amount: satang, days: Number(days), onSale });
      onSaved(`${name.trim()} saved.`);
    } catch (failure) {
      setError(errorText(failure, "That wasn't saved. Try again."));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent data-testid="voucher-product" onEscapeKeyDown={escapeClosesInfoTipFirst} className="[&_[data-slot=dialog-close]]:size-11">
        <DialogHeader>
          <DialogTitle>{product ? "Change voucher" : "Add voucher"}</DialogTitle>
          <DialogDescription>{product ? "For later sales. Sold vouchers don't change." : "Checkout offers it while it's on sale."}</DialogDescription>
        </DialogHeader>
        <form id={`${id}-form`} onSubmit={(event) => void submit(event)} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input id={`${id}-name`} className="h-11" autoComplete="off" autoFocus={!product} maxLength={VOUCHER_SALE.nameMax} placeholder="Birthday gift" disabled={saving} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-amount`}>Amount (฿)</Label>
            <Input id={`${id}-amount`} className="h-11 max-w-48 tabular-nums" autoComplete="off" inputMode="numeric" disabled={saving} value={amount} onChange={(event) => setAmount(event.target.value)} aria-invalid={wrongAmount || undefined} aria-describedby={`${id}-amount-rule`} />
            <p id={`${id}-amount-rule`} className={wrongAmount ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>Whole baht, {LIMITS}.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-days`}>Days valid</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input id={`${id}-days`} className="h-11 max-w-28 tabular-nums" autoComplete="off" inputMode="numeric" disabled={saving} value={days} onChange={(event) => setDays(event.target.value.replace(/\D/g, ""))} aria-invalid={wrongDays || undefined} aria-describedby={`${id}-days-rule`} />
              {DAYS.map((option) => <Button key={option} type="button" variant={days === String(option) ? "secondary" : "ghost"} className="h-11 min-w-14 tabular-nums" aria-pressed={days === String(option)} disabled={saving} onClick={() => setDays(String(option))}>{option}</Button>)}
            </div>
            <p id={`${id}-days-rule`} className={wrongDays ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>Counted from the day it&apos;s sold. The last day counts until 23:59.</p>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${id}-sale`}>On sale at Checkout</Label>
            <Switch id={`${id}-sale`} checked={onSale} disabled={saving} onCheckedChange={setOnSale} />
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </form>
        {product ? history
          ? <Suspense fallback={<Spinner label="Loading history" />}><History target={{ targetType: "voucherTemplate", targetId: product.templateId }} audience="staff" /></Suspense>
          : <Button type="button" variant="ghost" className="h-11 justify-self-start" onClick={() => setHistory(true)}>Show history</Button> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" className="h-11" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} className="h-11" disabled={saving || !ready}>{saving ? <Spinner label="Saving" className="text-current" /> : null}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
