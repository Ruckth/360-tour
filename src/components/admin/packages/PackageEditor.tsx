import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COMMERCE_LIMITS } from "convex/shared/commerce/caps";
import { isVoucherAmount, isVoucherDays, PACKAGE_SALE, VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { Trash2 } from "lucide-react";
import { lazy, Suspense, useDeferredValue, useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { escapeClosesInfoTipFirst } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { parseMoneyInput } from "@/lib/money-input";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { lengthsOf, needsWorth, offSaleInput, packageInput, partDrafts, type PackageRow, type PartDraft, type Services, valuedParts } from "./package-form";
import { PackageSplitBar } from "./PackageSplitBar";
import type { SplitRule } from "./package-split";

const History = lazy(() => import("@/components/checkout/EditHistory").then((module) => ({ default: module.HistoryList })));

const DAYS = [90, 180, 365] as const;
const NEW_SESSIONS = { kind: "session" as const, units: "5", serviceIds: [], durationMins: [], gone: [], worth: "" };
const digits = (text: string) => text.replace(/\D/g, "");
const newKey = (parts: readonly PartDraft[]) => `new-${parts.length}-${Date.now()}`;

/** Makes a package or changes one. A change is a new version for later sales; what was sold keeps its own terms. */
export function PackageEditor({ item, defaultDays, passOnAllowed, splitRule, onClose, onSaved }: { item: PackageRow | null; defaultDays: number; passOnAllowed: boolean; splitRule: SplitRule; onClose: () => void; onSaved: (message: string) => void }) {
  const id = useId();
  const save = useMutation(api.commerce.packages.savePackage);
  const services = useQuery(api.commerce.packages.packageServices, {});
  const [name, setName] = useState(item?.name ?? "");
  const [price, setPrice] = useState(item ? String(item.price / 100) : "");
  const [days, setDays] = useState(String(item?.days ?? defaultDays));
  const [allowTransfer, setAllowTransfer] = useState(item?.allowTransfer ?? true);
  const [onSale, setOnSale] = useState(item?.onSale ?? true);
  const [saved] = useState<PartDraft[]>(() => item ? partDrafts(item) : [{ key: "first", ...NEW_SESSIONS }]);
  const [parts, setParts] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const onlyOffSale = item && !onSale && parts === saved && name === item.name && price === String(item.price / 100) && days === String(item.days) && allowTransfer === item.allowTransfer;
  const input = onlyOffSale ? offSaleInput(item) : services ? packageInput({ name, price, days, allowTransfer, onSale, parts }, services) : null;
  const wrongDays = days !== "" && !isVoucherDays(Number(days));
  const full = parts.length >= COMMERCE_LIMITS.package.contents;
  const dirty = name !== (item?.name ?? "") || price !== (item ? String(item.price / 100) : "") || days !== String(item?.days ?? defaultDays)
    || allowTransfer !== (item?.allowTransfer ?? true) || onSale !== (item?.onSale ?? true) || JSON.stringify(parts) !== JSON.stringify(saved);
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const close = async () => { if (!saving && await confirmDiscard()) onClose(); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !input) return;
    setSaving(true);
    setError("");
    try {
      await save({ ...(item ? { packageId: item.packageId, expectedRevision: item.revision } : {}), ...input });
      onSaved(`${input.name} saved.`);
    } catch (failure) {
      setError(errorText(failure, "That wasn't saved. Try again."));
      setSaving(false);
    }
  }

  const valued = services && valuedParts(parts, services);
  const change = (key: string, part: PartDraft) => setParts((all) => all.map((row) => (row.key === key ? part : row)));
  const add = (part: PartDraft) => setParts((all) => [...all, part]);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      <DialogContent data-testid="package-editor" onEscapeKeyDown={escapeClosesInfoTipFirst} className="sm:max-w-2xl [&_[data-slot=dialog-close]]:size-11">
        <DialogHeader>
          <DialogTitle>{item ? "Change package" : "Add package"}</DialogTitle>
          <DialogDescription>{item ? "For later sales. Packages already sold keep the terms they were sold with." : "Checkout offers it while it's on sale."}</DialogDescription>
        </DialogHeader>
        <form id={`${id}-form`} onSubmit={(event) => void submit(event)} className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <div className="grid content-start gap-1.5">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input id={`${id}-name`} className="h-11" autoComplete="off" autoFocus={!item} maxLength={PACKAGE_SALE.nameMax} placeholder="Massage 5" disabled={saving} value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor={`${id}-price`}>Price (฿)</Label>
              <Input id={`${id}-price`} className="h-11 tabular-nums" autoComplete="off" inputMode="numeric" disabled={saving} value={price} onChange={(event) => setPrice(event.target.value)} aria-describedby={`${id}-price-rule`} />
              <p id={`${id}-price-rule`} className="text-xs text-muted-foreground">Whole baht.</p>
            </div>
          </div>
          <fieldset className="grid gap-3" disabled={saving}>
            <legend className="mb-1 text-sm font-medium">What&apos;s inside</legend>
            {services === undefined ? <Spinner label="Loading services" /> : parts.map((part, index) => (
              <PartCard key={part.key} title={part.kind === "session" ? "Sessions" : part.kind === "product" ? "Product" : "Gift voucher"} number={index + 1} onRemove={parts.length > 1 ? () => setParts((all) => all.filter((row) => row.key !== part.key)) : undefined}>
                {part.kind === "session" ? <SessionPart part={part} services={services} onChange={(next) => change(part.key, next)} />
                  : part.kind === "product" ? <ProductPart part={part} onChange={(next) => change(part.key, next)} />
                  : <VoucherPart part={part} onChange={(next) => change(part.key, next)} />}
                {part.kind !== "voucher" && (needsWorth(part, services) || part.worth) ? <Worth part={part} onChange={(worth) => change(part.key, { ...part, worth })} /> : null}
              </PartCard>
            ))}
            <div className="flex flex-wrap gap-1 border-t border-border pt-2">
              <Button type="button" variant="ghost" className="h-11" disabled={full} onClick={() => add({ key: newKey(parts), ...NEW_SESSIONS })}>Add sessions</Button>
              <Button type="button" variant="ghost" className="h-11" disabled={full} onClick={() => add({ key: newKey(parts), kind: "product", units: "1", label: "", product: null, ranged: false, gone: false, worth: "", alone: null })}>Add product</Button>
              {parts.some((part) => part.kind === "voucher") ? null : <Button type="button" variant="ghost" className="h-11" disabled={full} onClick={() => add({ key: newKey(parts), kind: "voucher", amount: "" })}>Add gift voucher</Button>}
            </div>
            {valued ? <PackageSplitBar title="How the price is shared" price={parseMoneyInput(price) || 0} contents={valued} rule={splitRule} /> : null}
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-days`}>Days valid</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input id={`${id}-days`} className="h-11 max-w-28 tabular-nums" autoComplete="off" inputMode="numeric" disabled={saving} value={days} onChange={(event) => setDays(digits(event.target.value))} aria-invalid={wrongDays || undefined} aria-describedby={`${id}-days-rule`} />
              {DAYS.map((option) => <Button key={option} type="button" variant={days === String(option) ? "secondary" : "ghost"} className="h-11 min-w-14 tabular-nums" aria-pressed={days === String(option)} disabled={saving} onClick={() => setDays(String(option))}>{option}</Button>)}
            </div>
            <p id={`${id}-days-rule`} className={wrongDays ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>Counted from the day it&apos;s sold. The last day counts until 23:59.</p>
          </div>
          <div className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor={`${id}-pass`}>Guest may pass sessions on</Label>
                {passOnAllowed ? null : <p className="text-xs text-muted-foreground">Off for all packages in Checkout rules.</p>}
              </div>
              <Switch id={`${id}-pass`} checked={allowTransfer && passOnAllowed} disabled={saving || !passOnAllowed} onCheckedChange={setAllowTransfer} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={`${id}-sale`}>On sale at Checkout</Label>
              <Switch id={`${id}-sale`} checked={onSale} disabled={saving} onCheckedChange={setOnSale} />
            </div>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </form>
        {item ? history
          ? <Suspense fallback={<Spinner label="Loading history" />}><History target={{ targetType: "package", targetId: item.packageId }} audience="staff" /></Suspense>
          : <Button type="button" variant="ghost" className="h-11 justify-self-start" onClick={() => setHistory(true)}>Show history</Button> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" className="h-11" disabled={saving} onClick={() => void close()}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} className="h-11" disabled={saving || !input}>{saving ? <Spinner label="Saving" className="text-current" /> : null}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PartCard({ title, number, onRemove, children }: { title: string; number: number; onRemove?: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={`Part ${number}: ${title}`} className="grid gap-3 border-t border-border pt-3">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <p className="font-medium">{title}</p>
        {onRemove ? <Button type="button" size="icon" variant="ghost" className="size-11" aria-label={`Remove part ${number}: ${title}`} onClick={onRemove}><Trash2 aria-hidden className="size-4" /></Button> : null}
      </div>
      {children}
    </div>
  );
}

function Units({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className="h-11 max-w-28 tabular-nums" autoComplete="off" inputMode="numeric" maxLength={3} value={value} onChange={(event) => onChange(digits(event.target.value))} />
    </div>
  );
}

function Worth({ part, onChange }: { part: Extract<PartDraft, { worth: string }>; onChange: (worth: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{part.kind === "session" ? "One session alone is worth (฿)" : "One alone is worth (฿)"}</Label>
      <Input id={id} className="h-11 max-w-48 tabular-nums" autoComplete="off" inputMode="numeric" value={part.worth} onChange={(event) => onChange(event.target.value)} aria-describedby={`${id}-rule`} />
      <p id={`${id}-rule`} className="text-xs text-muted-foreground">Its price is a range, so say what the split should use.</p>
    </div>
  );
}

/** More services than this get a search field above the list. */
const SEARCH_FROM = 8;

function SessionPart({ part, services, onChange }: { part: Extract<PartDraft, { kind: "session" }>; services: Services; onChange: (part: PartDraft) => void }) {
  const id = useId();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  // Chosen ones stay in view while another is searched for.
  const shown = services.filter((service) => part.serviceIds.includes(service.serviceId) || service.name.toLowerCase().includes(term));
  // Chosen, but guests can't book them any more: named, so they can be taken out.
  const gone = part.gone.filter((service) => part.serviceIds.includes(service.serviceId) && !services.some((offered) => offered.serviceId === service.serviceId));
  const offeredLengths = lengthsOf(services, part.serviceIds);
  const lengths = [...new Set([...offeredLengths, ...part.durationMins])].sort((a, b) => a - b);
  function choose(serviceId: Id<"services">, on: boolean) {
    const serviceIds = on ? [...part.serviceIds, serviceId] : part.serviceIds.filter((other) => other !== serviceId);
    const offered = lengthsOf(services, serviceIds);
    const kept = part.durationMins.filter((minutes) => offered.includes(minutes));
    // One length on offer needs no choice.
    onChange({ ...part, serviceIds, durationMins: kept.length ? kept : offered.length === 1 ? offered : [] });
  }
  return (
    <>
      <Units label="Sessions" value={part.units} onChange={(units) => onChange({ ...part, units })} />
      <div className="grid gap-1.5" role="group" aria-labelledby={`${id}-services`}>
        <p id={`${id}-services`} className="text-sm font-medium">For these services</p>
        {services.length > SEARCH_FROM ? <Input aria-label="Find a service" className="h-11" autoComplete="off" placeholder="Find a service" value={search} onChange={(event) => setSearch(event.target.value)} /> : null}
        {shown.length || gone.length ? (
          <ul className="grid max-h-64 divide-y divide-border overflow-y-auto border-y border-border">
            {gone.map((service) => (
              <li key={service.serviceId}>
                <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
                  <input type="checkbox" className="size-5 shrink-0 accent-foreground" checked onChange={() => choose(service.serviceId, false)} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{service.name}<span className="block text-xs text-destructive">No longer offered. Untick it to take it out.</span></span>
                </label>
              </li>
            ))}
            {shown.map((service) => (
              <li key={service.serviceId}>
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5 shrink-0 accent-foreground" checked={part.serviceIds.includes(service.serviceId)} disabled={!part.serviceIds.includes(service.serviceId) && part.serviceIds.length >= COMMERCE_LIMITS.servicesPerGrant} onChange={(event) => choose(service.serviceId, event.target.checked)} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{service.name}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{services.length ? "No service has this name." : "No services on offer yet. Add one in Services first."}</p>}
      </div>
      {lengths.length ? (
        <div className="grid gap-1.5" role="group" aria-labelledby={`${id}-lengths`}>
          <p id={`${id}-lengths`} className="text-sm font-medium">Length of a session</p>
          <div className="flex flex-wrap gap-2">
            {lengths.map((minutes) => {
              const on = part.durationMins.includes(minutes);
              return <Button key={minutes} type="button" variant={on ? "secondary" : "ghost"} className="h-11 tabular-nums" aria-pressed={on} onClick={() => onChange({ ...part, durationMins: on ? part.durationMins.filter((other) => other !== minutes) : [...part.durationMins, minutes] })}>{minutes} min{offeredLengths.includes(minutes) ? "" : " · no longer offered"}</Button>;
            })}
          </div>
          {part.durationMins.length ? null : <p className="text-xs text-muted-foreground">Choose at least one length to save.</p>}
        </div>
      ) : null}
    </>
  );
}

function ProductPart({ part, onChange }: { part: Extract<PartDraft, { kind: "product" }>; onChange: (part: PartDraft) => void }) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [picking, setPicking] = useState(!part.product);
  const term = useDeferredValue(search.trim());
  const found = useQuery(api.commerce.packages.packageProducts, picking ? { search: term } : "skip");
  function pick(label: string, product: NonNullable<typeof part.product>, ranged: boolean, alone: number | null) {
    onChange({ ...part, label, product, ranged, gone: false, worth: "", alone });
    setPicking(false);
  }
  const option = (key: string, label: string, detail: string, onClick: () => void) => (
    <li key={key}>
      <button type="button" onClick={onClick} className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span><span className="text-xs text-muted-foreground tabular-nums">{detail}</span>
      </button>
    </li>
  );
  return (
    <>
      {part.product && !picking ? (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 pl-3 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">{part.label}{"productId" in part.product ? " · guest chooses" : ""}{part.gone ? <span className="block text-xs text-destructive">No longer for sale. Change it or remove this part.</span> : null}</span>
          <Button type="button" variant="ghost" className="h-11" onClick={() => setPicking(true)}>Change</Button>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-search`}>Product</Label>
          <Input id={`${id}-search`} className="h-11" autoComplete="off" placeholder="Find a product" value={search} onChange={(event) => setSearch(event.target.value)} />
          {found === undefined ? <Spinner label="Loading products" /> : found.length ? (
            <ul className="grid max-h-64 overflow-y-auto" aria-label="Products">
              {found.flatMap((product) => [
                ...(product.variants.length > 1 ? [option(product.productId, `${product.name} · guest chooses`, `${product.variants.length} options`, () => pick(product.name, { productId: product.productId }, product.variants.some((variant) => variant.price === null), product.variants[0].price))] : []),
                ...product.variants.map((variant) => {
                  const label = product.name === variant.label ? product.name : `${product.name} · ${variant.label}`;
                  return option(variant.variantId, label, variant.price === null ? "Price range" : formatMoney(variant.price), () => pick(label, { variantId: variant.variantId }, variant.price === null, variant.price));
                }),
              ])}
            </ul>
          ) : <p className="text-sm text-muted-foreground">No product on sale has this name.</p>}
        </div>
      )}
      <Units label="How many" value={part.units} onChange={(units) => onChange({ ...part, units })} />
    </>
  );
}

function VoucherPart({ part, onChange }: { part: Extract<PartDraft, { kind: "voucher" }>; onChange: (part: PartDraft) => void }) {
  const id = useId();
  const wrong = part.amount !== "" && !isVoucherAmount(parseMoneyInput(part.amount) || 0);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Voucher value (฿)</Label>
      <Input id={id} className="h-11 max-w-48 tabular-nums" autoComplete="off" inputMode="numeric" value={part.amount} onChange={(event) => onChange({ ...part, amount: event.target.value })} aria-invalid={wrong || undefined} aria-describedby={`${id}-rule`} />
      <p id={`${id}-rule`} className={wrong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>Whole baht, {formatMoney(VOUCHER_SALE.min)} to {formatMoney(VOUCHER_SALE.max)}. It gets its own code when the package is paid.</p>
    </div>
  );
}
