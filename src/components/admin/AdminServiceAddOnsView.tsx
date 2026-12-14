import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { satangToBaht } from "convex/shared/money";
import { MAX_PRICE } from "convex/shared/orderMath";
import { TURNAROUND_STEP_MIN } from "convex/shared/appointmentWindow";
import { ADD_ON_NAME_MAX, hasRangedPrice, maxAddOnMinutes } from "convex/shared/serviceAddOns";
import { Archive, ArchiveRestore, PlusIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { HistoryDisclosure, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { SaveStatus, useSaveStatus } from "@/components/ui/save-status";
import { Skeleton } from "@/components/ui/skeleton";
import { parseMoneyInput } from "@/lib/money-input";
import { addOnMinutesLabel, addOnTerms } from "@/lib/service-add-ons";
import { priceSpan } from "@/lib/service-options";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

type AddOn = Doc<"serviceAddOns">;
type Service = Doc<"services">;
type Save = ReturnType<typeof useSaveStatus>;

const MINUTES_SAVE_DELAY = 500;
const formatMinutes = (minutes: number) => `${minutes.toLocaleString("en-US")} min`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** "Massage category · Foot reflexology", naming what an add-on goes with. */
function goesWith(addOn: AddOn, serviceNames: ReadonlyMap<string, string>) {
  const parts = [
    ...addOn.categories.map((category) => `${category} category`),
    ...addOn.serviceIds.map((id) => serviceNames.get(id) ?? "Removed service"),
  ];
  return parts.length ? parts.join(" · ") : "Not offered with any service yet";
}

/** Staff bookings › Add-ons: the list on the left, an editor that saves as you go on the right. */
export function AdminServiceAddOnsView() {
  const addOns = useQuery(api.services.addOns.listAddOns, { includeArchived: true });
  const services = useQuery(api.services.admin.listServices, { includeArchived: true });
  const createAddOn = useMutation(api.services.addOns.createAddOn);
  const archiveAddOn = useMutation(api.services.addOns.archiveAddOn);
  const restoreAddOn = useMutation(api.services.addOns.restoreAddOn);
  const save = useSaveStatus();
  const [selectedId, setSelectedId] = useState<Id<"serviceAddOns"> | null>(null);
  const [fresh, setFresh] = useState<Id<"serviceAddOns"> | null>(null);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  if (!addOns || !services) {
    return (
      <section role="status" aria-label="Loading add-ons" className="grid gap-3 border border-border bg-card p-4">
        <Skeleton className="h-4 w-72 max-w-full" />
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}
      </section>
    );
  }

  const serviceNames = new Map(services.map((service) => [service._id as string, service.name]));
  const archivedCount = addOns.filter((addOn) => addOn.status === "archived").length;
  const needle = search.trim().toLowerCase();
  const visible = addOns.filter((addOn) =>
    (showArchived || addOn.status === "active") &&
    `${addOn.name} ${goesWith(addOn, serviceNames)}`.toLowerCase().includes(needle));
  const selected = addOns.find((addOn) => addOn._id === selectedId) ?? visible[0] ?? null;

  async function add() {
    setError("");
    setCreating(true);
    try {
      const id = await createAddOn({ name: "New add-on", price: 0, durationMin: 0, categories: [], serviceIds: [] });
      setSearch("");
      setSelectedId(id);
      setFresh(id);
    } catch (err) {
      setError(errorText(err, "Could not add an add-on."));
    } finally {
      setCreating(false);
    }
  }

  const setStatus = (addOn: AddOn, status: AddOn["status"]) => {
    const [apply, revert] = status === "archived" ? [archiveAddOn, restoreAddOn] : [restoreAddOn, archiveAddOn];
    return save.run(async () => { await apply({ addOnId: addOn._id }); }, {
      key: `${addOn._id}:status`,
      what: status === "archived" ? `archiving ${addOn.name}` : `restoring ${addOn.name}`,
      undo: async () => { await revert({ addOnId: addOn._id }); },
    });
  };

  const addButton = (
    <Button size="sm" onClick={() => void add()} disabled={creating}>
      <PlusIcon aria-hidden className="size-4" />
      Add add-on
    </Button>
  );

  if (!addOns.length) {
    return (
      <section className="grid justify-items-center gap-3 border border-border bg-card px-4 py-12 text-center">
        <h2 className="text-base font-semibold text-foreground">No add-ons yet</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Add things a guest can add to a service, like hot stones or an oil upgrade. Each has a price and any extra minutes.
        </p>
        {addButton}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </section>
    );
  }

  return (
    <section className="border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <p className="min-w-0 basis-full text-sm text-muted-foreground lg:basis-auto lg:flex-1">
          Things a guest can add to a service. Their minutes keep the therapist booked, before the turnaround.
        </p>
        <Input
          type="search"
          aria-label="Search add-ons"
          placeholder="Search add-ons…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="min-h-11 w-full min-w-0 sm:w-56 lg:min-h-9"
        />
        {archivedCount ? (
          <Button size="sm" variant={showArchived ? "secondary" : "outline"} aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)}>
            Show archived ({archivedCount})
          </Button>
        ) : null}
        {addButton}
      </div>
      {error ? (
        <Alert variant="destructive" layout="strip">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <ul aria-label="Add-ons" className="divide-y divide-border border-b border-border md:border-r md:border-b-0">
          {visible.map((addOn) => {
            const archived = addOn.status === "archived";
            const current = addOn._id === selected?._id;
            return (
              <li key={addOn._id} className={cn("flex items-start gap-2 px-2 py-2", current && "bg-muted/60")}>
                <button
                  type="button"
                  aria-current={current || undefined}
                  onClick={() => setSelectedId(addOn._id)}
                  className="grid min-h-11 min-w-0 flex-1 gap-0.5 rounded-md px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{addOn.name}</span>
                    {archived ? <StatusBadge tone="muted" label="Archived" /> : null}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {addOnTerms(addOn)}{archived ? " · not offered" : ""}
                  </span>
                  <span className="text-xs break-words text-muted-foreground">{goesWith(addOn, serviceNames)}</span>
                </button>
                {archived ? (
                  <Button size="sm" variant="outline" className="mt-1" onClick={() => void setStatus(addOn, "active")}>
                    <ArchiveRestore aria-hidden className="size-4" />
                    Restore
                  </Button>
                ) : null}
              </li>
            );
          })}
          {visible.length === 0 ? (
            <li className="grid justify-items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground">
              {needle ? (
                <>
                  <span>No add-ons match “{search.trim()}”.</span>
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>Clear search</Button>
                </>
              ) : "Every add-on is archived."}
            </li>
          ) : null}
        </ul>
        {selected ? (
          <AddOnEditor
            key={selected._id}
            addOn={selected}
            addOns={addOns}
            services={services}
            save={save}
            autoFocus={selected._id === fresh}
            onStatus={(status) => void setStatus(selected, status)}
          />
        ) : (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Choose an add-on to edit it.</p>
        )}
      </div>
    </section>
  );
}

function AddOnEditor({
  addOn, addOns, services, save, autoFocus, onStatus,
}: {
  addOn: AddOn;
  addOns: readonly AddOn[];
  services: readonly Service[];
  save: Save;
  autoFocus: boolean;
  onStatus: (status: AddOn["status"]) => void;
}) {
  const updateAddOn = useMutation(api.services.addOns.updateAddOn);
  const id = useId();
  const [name, setName] = useState(addOn.name);
  const [price, setPrice] = useState(String(satangToBaht(addOn.price)));
  const [priceProblem, setPriceProblem] = useState("");
  const [minutes, setMinutes] = useState(addOn.durationMin);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; from: number; to: number } | null>(null);
  const archived = addOn.status === "archived";

  const update = (patch: Omit<Parameters<typeof updateAddOn>[0], "addOnId">) => updateAddOn({ addOnId: addOn._id, ...patch });
  const saveField = (key: string, what: string, apply: () => Promise<unknown>, undo: () => Promise<unknown>) =>
    save.run(async () => { await apply(); }, { key: `${addOn._id}:${key}`, what, undo: async () => { await undo(); } });

  // Extra time saves once the stepper rests, so a held + is one change with one Undo. The timer is
  // left running when the editor closes, so a value set just before switching still saves.
  const saveMinutes = (from: number, to: number) => {
    pending.current = null;
    if (from === to) return;
    void saveField("minutes", "extra time", () => update({ durationMin: to }), async () => {
      await update({ durationMin: from });
      setMinutes(from);
    });
  };
  function changeMinutes(next: number) {
    setMinutes(next);
    const from = pending.current?.from ?? addOn.durationMin;
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { from, to: next, timer: setTimeout(() => saveMinutes(from, next), MINUTES_SAVE_DELAY) };
  }

  function commitName() {
    const next = name.trim();
    const before = addOn.name;
    if (!next || next === before) {
      setName(before);
      return;
    }
    setName(next);
    void saveField("name", "name", () => update({ name: next }), async () => {
      await update({ name: before });
      setName(before);
    });
  }

  function commitPrice() {
    const next = parseMoneyInput(price);
    if (!Number.isFinite(next) || next < 0 || next > MAX_PRICE) {
      setPriceProblem(`Enter a price from 0 to ${formatMoney(MAX_PRICE, addOn.currency)}, with at most 2 decimals.`);
      return;
    }
    setPriceProblem("");
    const before = addOn.price;
    if (next === before) return;
    void saveField("price", "price", () => update({ price: next }), async () => {
      await update({ price: before });
      setPrice(String(satangToBaht(before)));
    });
  }

  const toggleLink = (field: "categories" | "serviceIds", value: string, on: boolean) => {
    const before = addOn[field] as readonly string[];
    const next = on ? [...before, value] : before.filter((item) => item !== value);
    const what = field === "categories" ? `${value} category` : "single services";
    const links = (values: readonly string[]) =>
      update(field === "categories" ? { categories: [...values] } : { serviceIds: values as Id<"services">[] });
    void saveField(field, what, () => links(next), () => links(before));
  };

  const active = services.filter((service) => service.status === "active");
  const takesAddOns = active.filter((service) => !hasRangedPrice(service)).sort((a, b) => a.name.localeCompare(b.name));
  const ranged = active.filter(hasRangedPrice).sort((a, b) => a.name.localeCompare(b.name));
  const categoryCounts = new Map<string, number>();
  for (const service of takesAddOns) categoryCounts.set(service.category, (categoryCounts.get(service.category) ?? 0) + 1);
  for (const category of addOn.categories) if (!categoryCounts.has(category)) categoryCounts.set(category, 0);
  const categories = [...categoryCounts].sort(([a], [b]) => a.localeCompare(b));
  const max = Math.max(minutes, maxAddOnMinutes(addOn, addOns.filter((other) => other.status === "active"), active));
  const offeredWith = takesAddOns.filter((service) => addOn.categories.includes(service.category) || addOn.serviceIds.includes(service._id));
  const terms = [addOn.name, minutes > 0 ? addOnMinutesLabel(minutes) : null, `+${formatMoney(addOn.price, addOn.currency)}`].filter(Boolean).join(" · ");

  return (
    <div className="grid min-w-0 content-start gap-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold text-foreground">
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
            value={name}
            maxLength={ADD_ON_NAME_MAX}
            autoFocus={autoFocus}
            onFocus={(event) => autoFocus && event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-price`}>Price ฿</Label>
          <Input
            id={`${id}-price`}
            inputMode="decimal"
            value={price}
            aria-invalid={priceProblem ? true : undefined}
            aria-describedby={priceProblem ? `${id}-price-error` : undefined}
            onChange={(event) => setPrice(event.target.value)}
            onBlur={commitPrice}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
            className="tabular-nums"
          />
          {priceProblem ? <p id={`${id}-price-error`} role="alert" className="text-xs text-destructive">{priceProblem}</p> : null}
        </div>
      </div>

      <div className="grid gap-2">
        <p id={`${id}-minutes`} className="text-sm font-medium">Extra time</p>
        <div role="group" aria-labelledby={`${id}-minutes`}>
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
          />
        </div>
        <p className="text-xs text-muted-foreground">Extra time in 5-minute steps. Use 0 if it adds no time, like an oil upgrade.</p>
      </div>

      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-medium">Goes with</legend>
        <LinkGroup title="Whole categories">
          {categories.length ? categories.map(([category, count]) => (
            <CheckRow
              key={category}
              label={category}
              badge={String(count)}
              badgeLabel={`${count} ${count === 1 ? "service" : "services"}`}
              checked={addOn.categories.includes(category)}
              onChange={(on) => toggleLink("categories", category, on)}
            />
          )) : <p className="text-xs text-muted-foreground">No services yet.</p>}
        </LinkGroup>
        <LinkGroup title="Single services">
          {takesAddOns.map((service) => {
            const viaCategory = addOn.categories.includes(service.category);
            return (
              <CheckRow
                key={service._id}
                label={service.name}
                hint={viaCategory ? `In the ${service.category} category` : undefined}
                checked={viaCategory || addOn.serviceIds.includes(service._id)}
                disabled={viaCategory}
                onChange={(on) => toggleLink("serviceIds", service._id, on)}
              />
            );
          })}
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
        <Button type="button" size="sm" variant="outline" onClick={() => onStatus(archived ? "active" : "archived")}>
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
