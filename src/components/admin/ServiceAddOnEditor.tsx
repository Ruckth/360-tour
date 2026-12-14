import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionArgs } from "convex/server";
import { satangToBaht } from "convex/shared/money";
import { MAX_PRICE } from "convex/shared/orderMath";
import { TURNAROUND_STEP_MIN } from "convex/shared/appointmentWindow";
import { ADD_ON_NAME_MAX, hasRangedPrice, maxAddOnMinutes } from "convex/shared/serviceAddOns";
import { Archive, ArchiveRestore } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { HistoryDisclosure, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { SaveStatus, useSaveStatus } from "@/components/ui/save-status";
import { parseMoneyInput } from "@/lib/money-input";
import { addOnMinutesLabel } from "@/lib/service-add-ons";
import { priceSpan } from "@/lib/service-options";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

type AddOn = Doc<"serviceAddOns">;
type Service = Doc<"services">;
type AddOnUpdate = Omit<FunctionArgs<typeof api.services.addOns.updateAddOn>, "addOnId">;

const MINUTES_SAVE_DELAY = 500;
const formatMinutes = (minutes: number) => `${minutes.toLocaleString("en-US")} min`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
/** Clears a field's draft once what was saved is what it still holds. */
const settled = (saved: unknown) => <T,>(draft: T | null): T | null => (draft === saved ? null : draft);

/**
 * One add-on's editor; the page keys it by add-on, so its save status, Undo and drafts are this
 * add-on's alone. Each field shows its draft while it is being edited or saved, else the saved value,
 * so a save, an Undo or someone else's edit shows up without wiping what is being typed.
 */
export function ServiceAddOnEditor({
  addOn, addOns, services, autoFocus, onFocused, onEdit, onLostSave,
}: {
  addOn: AddOn;
  addOns: readonly AddOn[];
  services: readonly Service[];
  /** A new add-on: focus and select its name once. */
  autoFocus: boolean;
  onFocused: () => void;
  /** Called before each save, so the page keeps this add-on open (archiving hides it from the list). */
  onEdit: () => void;
  /** A change still waiting to save when the editor closed failed; the page shows why. */
  onLostSave: (message: string) => void;
}) {
  const updateAddOn = useMutation(api.services.addOns.updateAddOn);
  const archiveAddOn = useMutation(api.services.addOns.archiveAddOn);
  const restoreAddOn = useMutation(api.services.addOns.restoreAddOn);
  const save = useSaveStatus();
  const id = useId();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState<string | null>(null);
  const [priceProblem, setPriceProblem] = useState("");
  const [minutesDraft, setMinutesDraft] = useState<number | null>(null);
  const [categoriesDraft, setCategoriesDraft] = useState<readonly string[] | null>(null);
  const [serviceIdsDraft, setServiceIdsDraft] = useState<readonly Id<"services">[] | null>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; from: number; to: number } | null>(null);
  const archived = addOn.status === "archived";
  const minutes = minutesDraft ?? addOn.durationMin;
  const categories = categoriesDraft ?? addOn.categories;
  const serviceIds = serviceIdsDraft ?? addOn.serviceIds;

  const update = (patch: AddOnUpdate) => updateAddOn({ addOnId: addOn._id, ...patch });
  const saveField = (key: string, what: string, apply: () => Promise<unknown>, undo: () => Promise<unknown>) => {
    onEdit();
    return save.run(async () => { await apply(); }, { key, what, undo: async () => { await undo(); } });
  };

  // Extra time saves once the stepper rests, so a held + is one change with one Undo. Closing the
  // editor (another add-on, another tab) saves a waiting change at once instead of dropping it.
  const flush = useRef({ update, onLostSave, name: addOn.name });
  useEffect(() => {
    flush.current = { update, onLostSave, name: addOn.name };
  });
  useEffect(() => () => {
    const waiting = pending.current;
    if (!waiting) return;
    clearTimeout(waiting.timer);
    pending.current = null;
    if (waiting.from === waiting.to) return;
    const { update: send, onLostSave: report, name } = flush.current;
    send({ durationMin: waiting.to }).catch((err: unknown) =>
      report(`Extra time for ${name} wasn’t saved: ${errorText(err, "Try again.")}`));
  }, []);

  const saveMinutes = (from: number, to: number) => {
    pending.current = null;
    if (from === to) {
      setMinutesDraft(null);
      return;
    }
    void saveField("minutes", "extra time", async () => {
      try {
        await update({ durationMin: to });
      } finally {
        setMinutesDraft(settled(to));
      }
    }, () => update({ durationMin: from }));
  };
  function changeMinutes(next: number) {
    onEdit();
    setMinutesDraft(next);
    const from = pending.current?.from ?? addOn.durationMin;
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { from, to: next, timer: setTimeout(() => saveMinutes(from, next), MINUTES_SAVE_DELAY) };
  }

  function commitName() {
    if (nameDraft === null) return;
    const typed = nameDraft;
    const next = typed.trim();
    const before = addOn.name;
    if (!next || next === before) {
      setNameDraft(null);
      return;
    }
    void saveField("name", "name", async () => {
      await update({ name: next });
      setNameDraft(settled(typed));
    }, () => update({ name: before }));
  }

  function commitPrice() {
    if (priceDraft === null) return;
    const typed = priceDraft;
    const next = parseMoneyInput(typed);
    if (!Number.isFinite(next) || next < 0 || next > MAX_PRICE) {
      setPriceProblem(`Enter a price from 0 to ${formatMoney(MAX_PRICE, addOn.currency)}, with at most 2 decimals.`);
      return;
    }
    setPriceProblem("");
    const before = addOn.price;
    if (next === before) {
      setPriceDraft(null);
      return;
    }
    void saveField("price", "price", async () => {
      await update({ price: next });
      setPriceDraft(settled(typed));
    }, () => update({ price: before }));
  }

  // Only services that can take add-ons are sent: a range-priced or missing one would refuse the save.
  const takesAddOnIds = new Set(services.filter((service) => !hasRangedPrice(service)).map((service) => service._id));
  const usable = (ids: readonly Id<"services">[]) => ids.filter((serviceId) => takesAddOnIds.has(serviceId));

  // Each toggle builds on the last one still saving, so two quick clicks never undo each other.
  function toggleCategory(category: string, on: boolean) {
    const before = categories;
    const next = on ? [...before, category] : before.filter((item) => item !== category);
    setCategoriesDraft(next);
    void saveField("categories", `${category} category`, async () => {
      try {
        await update({ categories: next });
      } finally {
        setCategoriesDraft(settled(next));
      }
    }, () => update({ categories: [...before] }));
  }

  function toggleService(serviceId: Id<"services">, on: boolean) {
    const before = usable(serviceIds);
    const next = usable(on ? [...before, serviceId] : before.filter((item) => item !== serviceId));
    setServiceIdsDraft(next);
    void saveField("serviceIds", "single services", async () => {
      try {
        await update({ serviceIds: next });
      } finally {
        setServiceIdsDraft(settled(next));
      }
    }, () => update({ serviceIds: before }));
  }

  function setStatus(status: AddOn["status"]) {
    const [apply, revert] = status === "archived" ? [archiveAddOn, restoreAddOn] : [restoreAddOn, archiveAddOn];
    void saveField("status", status === "archived" ? `archiving ${addOn.name}` : `restoring ${addOn.name}`,
      () => apply({ addOnId: addOn._id }), () => revert({ addOnId: addOn._id }));
  }

  const active = services.filter((service) => service.status === "active");
  const takesAddOns = active.filter((service) => !hasRangedPrice(service)).sort((a, b) => a.name.localeCompare(b.name));
  const ranged = active.filter(hasRangedPrice).sort((a, b) => a.name.localeCompare(b.name));
  // Archived services still linked stay listed, so staff can uncheck them.
  const archivedLinked = services
    .filter((service) => service.status === "archived" && serviceIds.includes(service._id) && !hasRangedPrice(service))
    .sort((a, b) => a.name.localeCompare(b.name));
  const categoryCounts = new Map<string, number>();
  for (const service of takesAddOns) categoryCounts.set(service.category, (categoryCounts.get(service.category) ?? 0) + 1);
  for (const category of categories) if (!categoryCounts.has(category)) categoryCounts.set(category, 0);
  const categoryRows = [...categoryCounts].sort(([a], [b]) => a.localeCompare(b));
  const links = { _id: addOn._id, categories, serviceIds };
  const max = Math.max(minutes, maxAddOnMinutes(links, addOns.filter((other) => other.status === "active"), active));
  const offeredWith = takesAddOns.filter((service) => categories.includes(service.category) || serviceIds.includes(service._id));
  const terms = [addOn.name, minutes > 0 ? addOnMinutesLabel(minutes) : null, `+${formatMoney(addOn.price, addOn.currency)}`].filter(Boolean).join(" · ");

  return (
    <div className="grid min-w-0 content-start gap-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 tabIndex={-1} className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold text-foreground focus-visible:outline-none">
          <span className="min-w-0 [overflow-wrap:anywhere]">Edit {addOn.name}</span>
          {archived ? <StatusBadge tone="muted" label="Archived" /> : null}
        </h2>
        <SaveStatus {...save.props} />
      </div>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            value={nameDraft ?? addOn.name}
            maxLength={ADD_ON_NAME_MAX}
            autoFocus={autoFocus}
            onFocus={(event) => {
              if (!autoFocus) return;
              event.currentTarget.select();
              onFocused();
            }}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-price`}>Price ฿</Label>
          <Input
            id={`${id}-price`}
            inputMode="decimal"
            value={priceDraft ?? String(satangToBaht(addOn.price))}
            aria-invalid={priceProblem ? true : undefined}
            aria-describedby={priceProblem ? `${id}-price-error` : undefined}
            onChange={(event) => setPriceDraft(event.target.value)}
            onBlur={commitPrice}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
            className="tabular-nums"
          />
          {priceProblem ? <p id={`${id}-price-error`} role="alert" className="text-xs text-destructive">{priceProblem}</p> : null}
        </div>
      </div>

      <div className="grid gap-2">
        <p id={`${id}-minutes`} className="text-sm font-medium">Extra time</p>
        {/* w-fit, so the limit note lines up under + rather than the column's far edge. */}
        <div role="group" aria-labelledby={`${id}-minutes`} className="w-fit">
          <QuantityStepper
            value={minutes}
            min={0}
            step={TURNAROUND_STEP_MIN}
            max={max}
            formatValue={formatMinutes}
            onChange={changeMinutes}
            decreaseLabel="Less extra time"
            increaseLabel="More extra time"
            limitMessage="Too long for one day"
            className="w-fit"
          />
        </div>
        <p className="text-xs text-muted-foreground">Extra time in 5-minute steps. Use 0 if it adds no time, like an oil upgrade.</p>
      </div>

      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-medium">Goes with</legend>
        <LinkGroup title="Whole categories">
          {categoryRows.length ? categoryRows.map(([category, count]) => (
            <CheckRow
              key={category}
              label={category}
              badge={String(count)}
              badgeLabel={`${count} ${count === 1 ? "service" : "services"}`}
              checked={categories.includes(category)}
              onChange={(on) => toggleCategory(category, on)}
            />
          )) : <p className="text-xs text-muted-foreground">No services yet.</p>}
        </LinkGroup>
        <LinkGroup title="Single services">
          {takesAddOns.map((service) => {
            const viaCategory = categories.includes(service.category);
            return (
              <CheckRow
                key={service._id}
                label={service.name}
                hint={viaCategory ? `In the ${service.category} category` : undefined}
                checked={viaCategory || serviceIds.includes(service._id)}
                disabled={viaCategory}
                onChange={(on) => toggleService(service._id, on)}
              />
            );
          })}
          {archivedLinked.map((service) => (
            <CheckRow
              key={service._id}
              label={service.name}
              hint="Archived, so not offered. Uncheck to remove it."
              checked
              onChange={(on) => toggleService(service._id, on)}
            />
          ))}
          {ranged.map((service) => (
            <CheckRow
              key={service._id}
              label={`${service.name} · ${priceSpan(service, (amount) => formatMoney(amount, service.currency))}`}
              hint="Can’t take add-ons: it has a price range, and Checkout can’t charge a range."
              checked={false}
              disabled
              onChange={() => undefined}
            />
          ))}
        </LinkGroup>
      </fieldset>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        <span className="font-medium text-foreground">Guests see:</span> {terms}
        {archived ? " — archived, so not offered." : offeredWith.length ? ` — with ${list(offeredWith.map((service) => service.name))}.` : " — not offered with any service yet."}
      </p>

      <div className="grid justify-items-start gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setStatus(archived ? "active" : "archived")}>
          {archived ? <ArchiveRestore aria-hidden className="size-4" /> : <Archive aria-hidden className="size-4" />}
          {archived ? "Restore" : "Archive"}
        </Button>
        <p className="text-xs text-muted-foreground">
          Every change saves on its own and can be undone for a few seconds. Archived add-ons stay on past bookings and receipts.
        </p>
      </div>

      <HistoryDisclosure>
        <RecordHistoryPanel entityType="serviceAddOn" entityId={addOn._id} title={`${addOn.name} history`} />
      </HistoryDisclosure>
    </div>
  );
}

function LinkGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <div className="grid gap-1 sm:grid-cols-2">{children}</div>
    </div>
  );
}

function CheckRow({
  label, hint, badge, badgeLabel, checked, disabled = false, onChange,
}: {
  label: string;
  hint?: string;
  badge?: string;
  badgeLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn("flex min-h-11 items-start gap-2 rounded-md px-2 py-2 text-sm", disabled ? "text-muted-foreground" : "cursor-pointer hover:bg-muted")}>
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-foreground"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="[overflow-wrap:anywhere]">
          {label}
          {badge !== undefined ? (
            <span className="ml-2 rounded-full border border-border px-1.5 text-xs tabular-nums text-muted-foreground" aria-label={badgeLabel}>{badge}</span>
          ) : null}
        </span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </label>
  );
}
