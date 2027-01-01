import { RangePriceFields } from "@/components/pricing/RangePriceFields";
import { assertRangedPrice } from "convex/shared/rangedPrice";
import { satangToBaht, percentToBasisPoints, basisPointsToPercent } from 'convex/shared/money';

import { useMutation, useQuery } from "convex/react";
import { CalendarColorPicker } from "@/components/admin/CalendarColorPicker";
import { useLocale, useTranslations } from "use-intl";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { ChevronLeft, ExternalLink, Lock } from "lucide-react";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/shared/format/errors";
import { handoffAcceptedReply, STAFF_REPLY_HOURS_MAX } from "convex/shared/handoffCopy";
import { MAX_DESK_EXTRA_GUESTS } from "convex/shared/guestCapacity";
import { publishBlocker } from "convex/shared/villaPublish";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import { ADMIN_PROPERTY_TABS, adminPropertyTabPath, type AdminPropertyTab } from "./admin-routes";
import { useConfirm } from "./ConfirmDialog";
import { ConflictNotice } from "./ConflictNotice";
import { useLiveDraft } from "./use-live-draft";
import { VillaTranslations } from "./VillaTranslations";
import { PropertyIntakeEditor } from "./IntakeProfileEditor";
import { useStaffAccess } from "./staff-access";
import { IcalSourcesPanel } from "./IcalSourcesDialog";
import { MobileSectionPicker } from "./MobileSectionPicker";
import { OtaRatesPanel } from "./OtaRatesDialog";
import { PropertyPhotosEditor } from "./PropertyPhotosEditor";
import { PropertyRoomsEditor } from "./PropertyRoomsEditor";
import { PublishChecklist } from "./PublishChecklist";
import { ConfigurationHistoryRecords, HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";
import { StatusBadge } from "./StatusBadge";
import { Field, PROPERTY_STATUS, SaveBar, Section, useSaver, type PropertyStatus } from "./property-form";
import { TabTitle } from "@/lib/react/use-tab-title";
import { VillaSwitcher } from "./VillaSwitcher";

type Property = Doc<"properties">;

const TABS = ADMIN_PROPERTY_TABS;
type Tab = AdminPropertyTab;

export function AdminPropertyEditor({ propertyId, tab = "details", onDirtyChange, onDeleted }: { propertyId: string; tab?: Tab; onDirtyChange?: (dirty: boolean) => void; onDeleted?: () => void }) {
  const router = useRouter();
  const access = useStaffAccess();
  const data = useQuery(api.catalog.adminProperties.get, { propertyId });
  const focusDirectPriceRef = useRef(false);
  const tabRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const priceInputRef = useRef<HTMLInputElement>(null);
  const [visitedPricing, setVisitedPricing] = useState(tab === "pricing");
  const [dirtyDetails, setDirtyDetails] = useState(false);
  const [dirtySlug, setDirtySlug] = useState(false);
  const [dirtyRates, setDirtyRates] = useState(false);
  const [dirtyIntake, setDirtyIntake] = useState(false);
  const [dirtyCallback, setDirtyCallback] = useState(false);
  const [dirtyLanguage, setDirtyLanguage] = useState(false);
  const dirty = dirtyDetails || dirtySlug || dirtyRates || dirtyIntake || dirtyCallback || dirtyLanguage;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  // Keep the OTA draft mounted while staff compare it with the direct price.
  if (tab === "pricing" && !visitedPricing) setVisitedPricing(true);

  useEffect(() => {
    if (!focusDirectPriceRef.current || tab !== "details") return;
    focusDirectPriceRef.current = false;
    priceInputRef.current?.focus();
    priceInputRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [tab]);

  function selectTab(next: Tab) {
    router.push(adminPropertyTabPath(propertyId, next), { scroll: false });
  }

  function jumpToDirectPrice() {
    focusDirectPriceRef.current = true;
    selectTab("details");
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 };
    if (event.key === " ") {
      event.preventDefault();
      selectTab(TABS[index][0]);
      return;
    }
    if (!(event.key in moves)) return;
    event.preventDefault();
    const next = (moves[event.key] + TABS.length) % TABS.length;
    selectTab(TABS[next][0]);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-4 px-4 py-4 sm:px-6">
      <Button asChild variant="ghost" size="sm" className="w-fit">
        <Link href="/admin/properties">
          <ChevronLeft aria-hidden className="size-4" />
          All villas
        </Link>
      </Button>
      {data === undefined ? (
        <div role="status" aria-label="Loading villa" className="grid gap-4">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-8 w-96 max-w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      ) : data === null ? (
        <div className="space-y-4"><p className="text-sm text-muted-foreground">This villa doesn&apos;t exist (it may have been deleted).</p><RecordHistoryPanel entityType="property" entityId={propertyId} /><ConfigurationHistoryRecords /></div>
      ) : (
        <>
          <PropertyHeader tab={tab} property={data.property} deleteBlocker={data.deleteBlocker} dirty={dirty} onDeleted={onDeleted ?? (() => router.push("/admin/properties"))} />
          {data.property.status !== "active" ? (
            <PublishChecklist property={data.property} roomCount={data.rooms.length} onOpen={selectTab} />
          ) : null}
          <MobileSectionPicker label="Villa sections" sections={TABS.map(([value, label]) => ({ value, label }))} value={tab} onSelect={(next) => {
            selectTab(next);
            return true;
          }} />
          <div role="tablist" aria-label="Villa sections" className="hidden gap-6 overflow-x-auto border-b border-border sm:flex">
            {TABS.map(([key, label], index) => (
              <Link
                key={key}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={`villa-tab-${key}`}
                href={adminPropertyTabPath(propertyId, key)}
                role="tab"
                aria-selected={tab === key}
                aria-controls="villa-tabpanel"
                tabIndex={tab === key ? 0 : -1}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                  event.preventDefault();
                  selectTab(key);
                }}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className={cn(
                  "-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 px-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  tab === key ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </Link>
            ))}
          </div>
          <div role="tabpanel" id="villa-tabpanel" aria-labelledby={`villa-tab-${tab}`} className="grid gap-4">
            <div key={data.property._id} hidden={tab !== "details"} className="grid gap-4">
              <DetailsForm property={data.property} priceInputRef={priceInputRef} onDirtyChange={setDirtyDetails} />
              <VillaTranslations property={data.property} onDirtyChange={setDirtyLanguage} />
              {access.capabilities.manageTeam && data.property.status !== "archived" ? (
                <PropertyIntakeEditor propertyId={data.property._id} onDirtyChange={setDirtyIntake} />
              ) : null}
              <div>
                <SlugForm property={data.property} locked={data.slugLocked} onDirtyChange={setDirtySlug} />
                <CallbackTimeForm property={data.property} onDirtyChange={setDirtyCallback} />
              </div>
            </div>
            {visitedPricing ? (
              <div hidden={tab !== "pricing"}>
                <Section
                  title="OTA rates"
                  description="Nightly prices on Booking.com, Agoda, Airbnb and Expedia, shown to guests next to the direct price."
                  actions={
                    <Link
                      href={adminPropertyTabPath(data.property._id, "details")}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                        event.preventDefault();
                        jumpToDirectPrice();
                      }}
                      className="inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Edit direct price and discount
                    </Link>
                  }
                >
                  <OtaRatesPanel propertyId={data.property._id} property={data.property} onDirtyChange={setDirtyRates} />
                </Section>
              </div>
            ) : null}
            <div className="grid gap-4 empty:hidden">
              {tab === "photos" ? (
                <PropertyPhotosEditor r2Uploads={data.r2Uploads} property={data.property} />
              ) : tab === "tourScenes" ? (
                <PropertyRoomsEditor r2Uploads={data.r2Uploads} propertyId={data.property._id} rooms={data.rooms} />
              ) : tab === "calendar" ? (
                <>
                  <VillaCalendarColor property={data.property} />
                  <Section title="Calendar links" description="A night sold on one site closes on all of them.">
                    <IcalSourcesPanel propertyId={data.property._id} />
                  </Section>
                </>
              ) : null}
            </div>
          </div>
          <HistoryDisclosure hint="changes and deleted villas">
            <RecordHistoryPanel entityType="property" entityId={data.property._id} title="Villa history" />
            <ConfigurationHistoryRecords />
          </HistoryDisclosure>
        </>
      )}
    </div>
  );
}

function PropertyHeader({ property, tab, deleteBlocker, dirty, onDeleted }: { property: Property; tab: Tab; deleteBlocker: string | null; dirty: boolean; onDeleted: () => void }) {
  const setStatus = useMutation(api.catalog.adminProperties.setStatus);
  const deleteDraft = useMutation(api.catalog.adminProperties.deleteDraft);
  const duplicate = useMutation(api.catalog.adminProperties.duplicate);
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorText(err, "Could not update the villa."));
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(status: PropertyStatus, title: string, description: string, confirmLabel: string) {
    if (!(await confirm({ title, description, confirmLabel }))) return;
    await act(() => setStatus({ propertyId: property._id, status }));
  }

  const blocked = publishBlocker(property) !== null;

  async function remove() {
    const ok = await confirm({
      title: `Delete ${property.name}?`,
      description: `Its rooms, reviews, OTA rates and calendar links are deleted too. This can't be undone.${dirty ? " Your unsaved changes will be discarded." : ""}`,
      confirmLabel: "Delete villa",
      destructive: true,
    });
    if (!ok) return;
    await act(async () => {
      await deleteDraft({ propertyId: property._id });
      onDeleted();
    });
  }

  const actions = (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="min-h-11"
        disabled={busy || dirty}
        title={dirty ? "Save changes before duplicating this villa" : "New draft with these details, photos, 360 rooms and OTA rates"}
        onClick={() =>
          act(async () => {
            const copyId = await duplicate({ propertyId: property._id });
            router.push(`/admin/properties/${copyId}`);
          })
        }
      >
        Duplicate
      </Button>
      {property.status === "draft" ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={busy || deleteBlocker !== null}
            aria-describedby={deleteBlocker ? "delete-blocker" : undefined}
            onClick={remove}
          >
            Delete draft
          </Button>
          <Button
            size="sm"
            disabled={busy || blocked}
            aria-describedby={blocked ? "before-publishing" : undefined}
            onClick={() =>
              changeStatus("active", "Publish this villa?", "Guests can see and book it, and the AI concierge offers it in chat.", "Publish")
            }
          >
            Publish
          </Button>
        </>
      ) : property.status === "active" ? (
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
          disabled={busy}
          onClick={() =>
            changeStatus("archived", "Archive this villa?", "It's hidden from guests and chat. Existing bookings stay as they are. You can restore it later.", "Archive")
          }
        >
          Archive
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={busy || blocked}
          aria-describedby={blocked ? "before-publishing" : undefined}
          onClick={() => changeStatus("active", "Restore this villa?", "Guests can see and book it again.", "Restore")}
        >
          Restore
        </Button>
      )}
    </>
  );
  // The admin shell already has the page's h1 (for screen readers); the villa name is the h2.
  return (
    <section className="grid gap-2 border-b border-border pb-3">
      <PaneHeader
        level="page"
        title={<><VillaSwitcher propertyId={property._id} name={property.name} tab={tab} /><TabTitle record={property.name} /></>}
        badge={<StatusBadge {...PROPERTY_STATUS[property.status]} />}
        description={
          <>
            <p>
              /rooms/{property.slug}
              {property.status === "active" ? (
                <a href={`/rooms/${property.slug}`} target="_blank" rel="noreferrer" aria-label="Open the villa page" className="ms-1 inline-flex rounded-sm align-middle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ExternalLink aria-hidden className="size-3" />
                </a>
              ) : null}
            </p>
            {dirty ? <p className="mt-1 font-medium">Unsaved changes</p> : null}
            {error ? <p role="alert" className="mt-1 text-sm text-destructive">{error}</p> : null}
          </>
        }
        actions={actions}
      />
      {property.status === "draft" && deleteBlocker ? (
        <p id="delete-blocker" className="text-xs text-muted-foreground">
          {deleteBlocker}
        </p>
      ) : null}
    </section>
  );
}

/** A saver whose "Saved" goes away as soon as the form differs from what is stored again. */
function useDraftSaver(unsaved: boolean, onDirtyChange: (dirty: boolean) => void) {
  const save = useSaver();
  useEffect(() => onDirtyChange(unsaved), [unsaved, onDirtyChange]);
  return { ...save, saved: save.saved && !unsaved };
}

const DETAIL_LABELS = {
  name: "Name", tagline: "Tagline", description: "Description", price: "Price", currency: "Currency",
  directDiscountPercent: "Direct discount", maxGuests: "Max guests", deskExtraGuests: "Extra guests",
  bedrooms: "Bedrooms", bathrooms: "Bathrooms", area: "Area", amenities: "Amenities",
};
type DetailField = keyof typeof DETAIL_LABELS;
const NUMBER_FIELDS = ["directDiscountPercent", "maxGuests", "deskExtraGuests", "bedrooms", "bathrooms", "area"] as const;
type Price = { fixed: string; ranged: Property["rangedPrice"] };

function detailValues(property: Property) {
  return {
    name: property.name,
    tagline: property.tagline,
    description: property.description,
    price: { fixed: String(satangToBaht(property.pricePerNight)), ranged: property.rangedPrice } as Price,
    currency: property.currency,
    directDiscountPercent: String(basisPointsToPercent(property.directDiscountPercent)),
    maxGuests: String(property.maxGuests),
    deskExtraGuests: String(property.deskExtraGuests ?? 0),
    bedrooms: String(property.bedrooms),
    bathrooms: String(property.bathrooms),
    area: String(property.area),
    amenities: property.amenities.join("\n"),
  };
}
type Details = ReturnType<typeof detailValues>;

const textLines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

/** How two values of a field compare: as the server would store them. */
function storedForm(key: DetailField, value: Details[DetailField]): string {
  if (typeof value !== "string") {
    const { fixed, ranged } = value;
    return ranged ? JSON.stringify(Object.entries(ranged).sort(([a], [b]) => a.localeCompare(b))) : String(Number(fixed));
  }
  if (key === "amenities") return textLines(value).join("\n");
  if (key === "currency") return value.trim().toUpperCase();
  return (NUMBER_FIELDS as readonly string[]).includes(key) ? String(Number(value)) : value.trim();
}

function DetailsForm({ property, priceInputRef, onDirtyChange }: { property: Property; priceInputRef: RefObject<HTMLInputElement | null>; onDirtyChange: (dirty: boolean) => void }) {
  const update = useMutation(api.catalog.properties.update);
  const form = useLiveDraft<Details>(detailValues(property), property.revision ?? 0, storedForm);
  const { draft, set } = form;
  const save = useDraftSaver(form.mine.length > 0, onDirtyChange);
  const rangedPrice = draft.price.ranged;

  /** Only what this person changed is sent: an untouched field can never put an old value back. */
  function changes() {
    const values = Object.fromEntries(form.mine.map((key) => [key, draft[key]])) as Partial<Details>;
    const args: Record<string, unknown> = {};
    for (const key of form.mine) {
      if (key === "price") {
        const { ranged, fixed } = draft.price;
        if (ranged) assertRangedPrice(ranged);
        const pricePerNight = ranged?.minimum ?? parseMoneyInput(fixed.trim());
        if (!Number.isFinite(pricePerNight)) throw new Error("Enter a price with at most 2 decimals.");
        Object.assign(args, { pricePerNight, rangedPrice: ranged ?? null });
      } else if (key === "amenities") args[key] = textLines(draft[key]);
      else if (key === "directDiscountPercent") args[key] = percentToBasisPoints(Number(draft[key]));
      else if ((NUMBER_FIELDS as readonly string[]).includes(key)) args[key] = Number(draft[key]);
      else args[key] = draft[key].trim();
    }
    return { values, args };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save.run(async () => {
      const { values, args } = changes();
      if (!form.mine.length) return;
      await form.send(values, () => update({ propertyId: property._id, ...args, expectedRevision: form.revision }));
    });
  }

  const text = (key: Exclude<DetailField, "price">) => ({
    name: key,
    value: draft[key],
    onChange: (event: { target: { value: string } }) => set(key, event.target.value),
  });

  return (
    <Section title="Details" description="Used by the AI concierge, the chat channels and the booking flow.">
      <form onSubmit={submit} className="grid gap-4">
        {form.clash.length ? (
          <ConflictNotice onReload={form.keepMine}>
            {`Someone else also changed: ${form.clash.map((key) => DETAIL_LABELS[key as DetailField]).join(", ")}.`}
          </ConflictNotice>
        ) : null}
        <Field label="Name" htmlFor="pr-name">
          <Input id="pr-name" {...text("name")} required />
        </Field>
        <Field label="Tagline" htmlFor="pr-tagline">
          <Input id="pr-tagline" {...text("tagline")} />
        </Field>
        <Field label="Description" htmlFor="pr-description">
          <Textarea id="pr-description" {...text("description")} className="min-h-24" />
        </Field>
        {draft.currency.trim().toUpperCase() !== "THB" ? (
          <Alert variant="warning" data-testid="villa-currency">
            <AlertDescription className="grid justify-items-start gap-2">
              <p>This villa is stored in {draft.currency}, so Checkout leaves it out. To correct it, change it to ฿ and check every price: the numbers are not converted.</p>
              <Button type="button" variant="ghost" className="min-h-11 underline underline-offset-4" onClick={() => set("currency", "THB")}>Change to ฿</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {!rangedPrice && <Field label={draft.currency.trim().toUpperCase() === "THB" ? "Price per night (฿), incl. VAT and service charge" : "Price per night, incl. VAT and service charge"} htmlFor="pr-price">
            <Input ref={priceInputRef} id="pr-price" name="pricePerNight" type="number" step="0.01" min={0} value={draft.price.fixed} onChange={event => set("price", { fixed: event.target.value, ranged: undefined })} required />
          </Field>}
          <Field label="Direct discount (%)" htmlFor="pr-discount">
            <Input id="pr-discount" type="number" step="0.01" min={0} max={100} {...text("directDiscountPercent")} required />
          </Field>
          <Field label="Max guests" htmlFor="pr-guests">
            <Input id="pr-guests" type="number" min={1} {...text("maxGuests")} required />
          </Field>
          <Field label="Extra guests staff can add" htmlFor="pr-extra-guests" className="col-span-full">
            <Input id="pr-extra-guests" type="number" min={0} max={MAX_DESK_EXTRA_GUESTS} step={1} {...text("deskExtraGuests")} aria-describedby="pr-extra-guests-hint" className="w-24" />
            <p id="pr-extra-guests-hint" className="text-xs text-muted-foreground">For babies or an extra bed. Only staff bookings can use these; the website and chat stay at the maximum.</p>
          </Field>
          <Field label="Bedrooms" htmlFor="pr-bedrooms">
            <Input id="pr-bedrooms" type="number" min={0} {...text("bedrooms")} required />
          </Field>
          <Field label="Bathrooms" htmlFor="pr-bathrooms">
            <Input id="pr-bathrooms" type="number" min={0} step={0.5} {...text("bathrooms")} required />
          </Field>
          <Field label="Area (m²)" htmlFor="pr-area">
            <Input id="pr-area" type="number" min={0} {...text("area")} required />
          </Field>
        </div>
        <RangePriceFields value={rangedPrice} onChange={(value) => set("price", { fixed: draft.price.fixed, ranged: value })} fixedAmount={parseMoneyInput(draft.price.fixed)} currency={draft.currency.trim().toUpperCase()} showCancellationPolicy={false} />
        <Field label="Amenities (one per line)" htmlFor="pr-amenities">
          <Textarea id="pr-amenities" {...text("amenities")} className="min-h-40" />
        </Field>
        <SaveBar save={save} />
      </form>
    </Section>
  );
}

/** The villa's colour on the admin calendar; it saves as soon as a colour is picked. */
function VillaCalendarColor({ property }: { property: Property }) {
  const t = useTranslations("Commerce.calendar");
  const setColor = useMutation(api.catalog.adminProperties.setCalendarColor);
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState("");
  const value = pending !== undefined ? pending : property.calendarColor ?? null;
  return (
    <Section title={t("calendarColour")} description={t("villaColourHelp")}>
      <CalendarColorPicker
        label={t("calendarColour")}
        allowAutomatic
        value={value}
        onChange={async (next) => {
          setPending(next);
          setError("");
          try {
            await setColor({ propertyId: property._id, color: next });
          } catch (err) {
            setError(errorText(err, t("saveFailed")));
          } finally {
            setPending(undefined);
          }
        }}
      />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </Section>
  );
}

/**
 * A villa setting that is seldom changed, folded. It opens by itself when it gets something unsaved or
 * a mistake, and says so on its closed line if staff close it again.
 */
function VillaFold({ title, value, unsaved, problem, children }: { title: string; value: string; unsaved: boolean; problem: boolean; children: ReactNode }) {
  const flag = problem ? "needs a look" : unsaved ? "not saved" : "";
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState("");
  if (flag !== seen) {
    setSeen(flag);
    if (flag) setOpen(true);
  }
  return (
    <Disclosure label={title} hint={flag || value} open={open} onOpenChange={setOpen} className="border-t border-border" contentClassName="space-y-3">
      {children}
    </Disclosure>
  );
}

/** This resort's promised callback time; guests of other villas never see it. */
function CallbackTimeForm({ property, onDirtyChange }: { property: Property; onDirtyChange: (dirty: boolean) => void }) {
  const locale = useLocale();
  const setHours = useMutation(api.catalog.adminProperties.setStaffReplyHours);
  const form = useLiveDraft({ hours: property.staffReplyHours ? String(property.staffReplyHours) : "" }, property.revision ?? 0);
  const { hours } = form.draft;
  const save = useDraftSaver(form.mine.length > 0, onDirtyChange);
  const preview = handoffAcceptedReply(locale, Number(hours) || 0);
  return (
    <VillaFold title="Callback time" value={property.staffReplyHours ? `${property.staffReplyHours} h` : "as soon as possible"} unsaved={form.mine.length > 0} problem={Boolean(save.error) || form.clash.length > 0}>
      <p className="text-muted-foreground">Set the reply time guests see after a callback request. Leave blank for “as soon as possible”.</p>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run(() => form.send({ hours }, () => setHours({ propertyId: property._id, hours: hours.trim() === "" ? null : Number(hours), expectedRevision: form.revision })));
        }}
      >
        {form.clash.length ? <ConflictNotice onReload={form.keepMine}>{`Someone else set this to ${property.staffReplyHours ?? "as soon as possible"}.`}</ConflictNotice> : null}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Hours" htmlFor="pr-callback-hours" className="w-40">
            <Input id="pr-callback-hours" type="number" inputMode="numeric" min={1} max={STAFF_REPLY_HOURS_MAX} step={1} placeholder="As soon as possible"
              value={hours} onChange={(event) => form.set("hours", event.target.value)} aria-describedby="pr-callback-preview" />
          </Field>
          <SaveBar save={save} compact />
        </div>
        <p id="pr-callback-preview" className="text-sm text-muted-foreground">Guests see: “{preview}”</p>
      </form>
    </VillaFold>
  );
}

function SlugForm({ property, locked, onDirtyChange }: { property: Property; locked: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const setSlug = useMutation(api.catalog.adminProperties.setSlug);
  const form = useLiveDraft({ slug: property.slug }, property.revision ?? 0);
  const { slug } = form.draft;
  const save = useDraftSaver(form.mine.length > 0, onDirtyChange);

  return (
    <VillaFold title="Web address" value={`/rooms/${property.slug}`} unsaved={form.mine.length > 0} problem={Boolean(save.error) || form.clash.length > 0}>
      <p className="text-muted-foreground">The villa page lives at /rooms/&lt;web address&gt;. Lowercase letters, numbers and dashes.</p>
      {locked ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="font-medium text-foreground">/rooms/{property.slug}</span> is locked because this villa has bookings:
            confirmation emails, payment links and guests&apos; saved links point to it.
          </span>
        </p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            // The server tidies the address; the field then shows the stored one.
            void save.run(async () => {
              if (form.mine.length) await form.send({ slug }, () => setSlug({ propertyId: property._id, slug, expectedRevision: form.revision }));
            });
          }}
        >
          {form.clash.length ? <div className="w-full"><ConflictNotice onReload={form.keepMine}>{`Someone else changed this to ${property.slug}.`}</ConflictNotice></div> : null}
          <Field label="Web address" htmlFor="pr-slug" className="min-w-60 flex-1">
            <Input id="pr-slug" value={slug} onChange={(event) => form.set("slug", event.target.value)} required />
          </Field>
          <SaveBar save={save} compact />
        </form>
      )}
    </VillaFold>
  );
}
