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
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/shared/format/errors";
import { handoffAcceptedReply, STAFF_REPLY_HOURS_MAX } from "convex/shared/handoffCopy";
import { MAX_DESK_EXTRA_GUESTS } from "convex/shared/guestCapacity";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import { ADMIN_PROPERTY_TABS, adminPropertyTabPath, type AdminPropertyTab } from "./admin-routes";
import { useConfirm } from "./ConfirmDialog";
import { PropertyIntakeEditor } from "./IntakeProfileEditor";
import { useStaffAccess } from "./staff-access";
import { IcalSourcesPanel } from "./IcalSourcesDialog";
import { MobileSectionPicker } from "./MobileSectionPicker";
import { OtaRatesPanel } from "./OtaRatesDialog";
import { PropertyPhotosEditor } from "./PropertyPhotosEditor";
import { PropertyRoomsEditor } from "./PropertyRoomsEditor";
import { ConfigurationHistoryRecords, HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";
import { StatusBadge } from "./StatusBadge";
import { Field, PROPERTY_STATUS, SaveBar, Section, useSaver, type PropertyStatus } from "./property-form";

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
  const dirty = dirtyDetails || dirtySlug || dirtyRates || dirtyIntake || dirtyCallback;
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
          <PropertyHeader property={data.property} deleteBlocker={data.deleteBlocker} dirty={dirty} onDeleted={onDeleted ?? (() => router.push("/admin/properties"))} />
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
              <SlugForm property={data.property} locked={data.slugLocked} onDirtyChange={setDirtySlug} />
              <CallbackTimeForm property={data.property} onDirtyChange={setDirtyCallback} />
              {access.capabilities.manageTeam && data.property.status !== "archived" ? (
                <PropertyIntakeEditor propertyId={data.property._id} onDirtyChange={setDirtyIntake} />
              ) : null}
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
                  <OtaRatesPanel propertyId={data.property._id} onDirtyChange={setDirtyRates} />
                </Section>
              </div>
            ) : null}
            {tab === "photos" ? (
              <PropertyPhotosEditor r2Uploads={data.r2Uploads} property={data.property} />
            ) : tab === "tourScenes" ? (
              <PropertyRoomsEditor r2Uploads={data.r2Uploads} propertyId={data.property._id} rooms={data.rooms} />
            ) : tab === "calendar" ? (
              <>
              <VillaCalendarColor property={data.property} />
              <Section title="Calendar sync" description="Import iCal feeds every 30 minutes and export confirmed bookings to other platforms.">
                <IcalSourcesPanel propertyId={data.property._id} />
              </Section>
              </>
            ) : null}
          </div>
          <RecordHistoryPanel entityType="property" entityId={data.property._id} title="Villa history" />
          <HistoryDisclosure hint="deleted villas"><ConfigurationHistoryRecords /></HistoryDisclosure>
        </>
      )}
    </div>
  );
}

function PropertyHeader({ property, deleteBlocker, dirty, onDeleted }: { property: Property; deleteBlocker: string | null; dirty: boolean; onDeleted: () => void }) {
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

  async function remove() {
    const ok = await confirm({
      title: `Delete ${property.name}?`,
      description: `Its rooms, reviews, OTA rates and calendar feeds are deleted too. This can't be undone.${dirty ? " Your unsaved changes will be discarded." : ""}`,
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
        variant="outline"
        size="sm"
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
            variant="outline"
            size="sm"
            disabled={busy || deleteBlocker !== null}
            aria-describedby={deleteBlocker ? "delete-blocker" : undefined}
            onClick={remove}
          >
            Delete draft
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              changeStatus("active", "Publish this villa?", "Guests can see and book it, and the AI concierge offers it in chat.", "Publish")
            }
          >
            Publish
          </Button>
        </>
      ) : property.status === "active" ? (
        <Button
          variant="outline"
          size="sm"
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
          disabled={busy}
          onClick={() => changeStatus("active", "Restore this villa?", "Guests can see and book it again.", "Restore")}
        >
          Restore
        </Button>
      )}
    </>
  );
  // The admin shell already has the page's h1 (for screen readers); the villa name is the h2.
  return (
    <section className="grid gap-2 border border-border bg-card px-4 py-3">
      <PaneHeader
        level="page"
        title={property.name}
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

function useVillaFormSaver(onDirtyChange: (dirty: boolean) => void) {
  const save = useSaver();
  const [editedSinceSubmit, setEditedSinceSubmit] = useState(false);
  const edits = useRef(0);
  return {
    ...save,
    saved: save.saved && !editedSinceSubmit,
    markEdited: () => {
      edits.current++;
      setEditedSinceSubmit(true);
      onDirtyChange(true);
    },
    async run(action: () => Promise<unknown>) {
      const submitting = edits.current;
      setEditedSinceSubmit(false);
      const saved = await save.run(action);
      if (saved && edits.current === submitting) onDirtyChange(false);
      return saved;
    },
  };
}

function DetailsForm({ property, priceInputRef, onDirtyChange }: { property: Property; priceInputRef: RefObject<HTMLInputElement | null>; onDirtyChange: (dirty: boolean) => void }) {
  const update = useMutation(api.catalog.properties.update);
  const [rangedPrice, setRangedPrice] = useState(property.rangedPrice);
  const [fixedPrice, setFixedPrice] = useState(() => String(satangToBaht(property.pricePerNight)));
  const [currency, setCurrency] = useState(property.currency);
  const save = useVillaFormSaver(onDirtyChange);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const lines = (name: string) => text(name).split("\n").map((line) => line.trim()).filter(Boolean);
    void save.run(() => {
      if (rangedPrice) assertRangedPrice(rangedPrice);
      const pricePerNight = rangedPrice?.minimum ?? parseMoneyInput(text("pricePerNight"));
      if (!Number.isFinite(pricePerNight)) throw new Error("Enter a price with at most 2 decimals.");
      return update({
        propertyId: property._id,
        name: text("name"),
        tagline: text("tagline"),
        description: text("description"),
        pricePerNight,
        rangedPrice: rangedPrice ?? null,
        currency: text("currency"),
        directDiscountPercent: percentToBasisPoints(Number(text("directDiscountPercent"))),
        maxGuests: Number(text("maxGuests")),
        deskExtraGuests: Number(text("deskExtraGuests") || 0),
        bedrooms: Number(text("bedrooms")),
        bathrooms: Number(text("bathrooms")),
        area: Number(text("area")),
        amenities: lines("amenities"),
      });
    });
  }

  return (
    <Section title="Details" description="Used by the AI concierge, the chat channels and the booking flow.">
      <form onSubmit={submit} onChange={save.markEdited} className="grid gap-4">
        <Field label="Name" htmlFor="pr-name">
          <Input id="pr-name" name="name" defaultValue={property.name} required />
        </Field>
        <Field label="Tagline" htmlFor="pr-tagline">
          <Input id="pr-tagline" name="tagline" defaultValue={property.tagline} />
        </Field>
        <Field label="Description" htmlFor="pr-description">
          <Textarea id="pr-description" name="description" defaultValue={property.description} className="min-h-24" />
        </Field>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {!rangedPrice && <Field label="Price per night, incl. VAT and service charge" htmlFor="pr-price">
            <Input ref={priceInputRef} id="pr-price" name="pricePerNight" type="number" step="0.01" min={0} value={fixedPrice} onChange={event => setFixedPrice(event.target.value)} required />
          </Field>}
          <Field label="Currency" htmlFor="pr-currency">
            <Input id="pr-currency" name="currency" maxLength={3} value={currency} onChange={event => setCurrency(event.target.value)} required />
          </Field>
          <Field label="Direct discount (%)" htmlFor="pr-discount">
            <Input id="pr-discount" name="directDiscountPercent" type="number" step="0.01" min={0} max={100} defaultValue={basisPointsToPercent(property.directDiscountPercent)} required />
          </Field>
          <Field label="Max guests" htmlFor="pr-guests">
            <Input id="pr-guests" name="maxGuests" type="number" min={1} defaultValue={property.maxGuests} required />
          </Field>
          <Field label="Extra guests staff can add" htmlFor="pr-extra-guests" className="col-span-full">
            <Input id="pr-extra-guests" name="deskExtraGuests" type="number" min={0} max={MAX_DESK_EXTRA_GUESTS} step={1} defaultValue={property.deskExtraGuests ?? 0} aria-describedby="pr-extra-guests-hint" className="w-24" />
            <p id="pr-extra-guests-hint" className="text-xs text-muted-foreground">For babies or an extra bed. Only staff bookings can use these; the website and chat stay at the maximum.</p>
          </Field>
          <Field label="Bedrooms" htmlFor="pr-bedrooms">
            <Input id="pr-bedrooms" name="bedrooms" type="number" min={0} defaultValue={property.bedrooms} required />
          </Field>
          <Field label="Bathrooms" htmlFor="pr-bathrooms">
            <Input id="pr-bathrooms" name="bathrooms" type="number" min={0} step={0.5} defaultValue={property.bathrooms} required />
          </Field>
          <Field label="Area (m²)" htmlFor="pr-area">
            <Input id="pr-area" name="area" type="number" min={0} defaultValue={property.area} required />
          </Field>
        </div>
        <RangePriceFields value={rangedPrice} onChange={(value) => { setRangedPrice(value); save.markEdited(); }} fixedAmount={parseMoneyInput(fixedPrice)} currency={currency.trim().toUpperCase()} showCancellationPolicy={false} />
        <Field label="Amenities (one per line)" htmlFor="pr-amenities">
          <Textarea id="pr-amenities" name="amenities" defaultValue={property.amenities.join("\n")} className="min-h-40" />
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

/** This resort's promised callback time; guests of other villas never see it. */
function CallbackTimeForm({ property, onDirtyChange }: { property: Property; onDirtyChange: (dirty: boolean) => void }) {
  const locale = useLocale();
  const setHours = useMutation(api.catalog.adminProperties.setStaffReplyHours);
  const [hours, setHoursValue] = useState(property.staffReplyHours ? String(property.staffReplyHours) : "");
  const save = useVillaFormSaver(onDirtyChange);
  const preview = handoffAcceptedReply(locale, Number(hours) || 0);
  return (
    <Section title="Callback time" description="Set the reply time guests see after a callback request. Leave blank for “as soon as possible”.">
      <form
        className="grid gap-3"
        onChange={save.markEdited}
        onSubmit={(event) => {
          event.preventDefault();
          void save.run(() => setHours({ propertyId: property._id, hours: hours.trim() === "" ? null : Number(hours), expectedRevision: property.revision ?? 0 }));
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Hours" htmlFor="pr-callback-hours" className="w-40">
            <Input id="pr-callback-hours" type="number" inputMode="numeric" min={1} max={STAFF_REPLY_HOURS_MAX} step={1} placeholder="As soon as possible"
              value={hours} onChange={(event) => setHoursValue(event.target.value)} aria-describedby="pr-callback-preview" />
          </Field>
          <SaveBar save={save} compact />
        </div>
        <p id="pr-callback-preview" className="text-sm text-muted-foreground">Guests see: “{preview}”</p>
      </form>
    </Section>
  );
}

function SlugForm({ property, locked, onDirtyChange }: { property: Property; locked: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const setSlug = useMutation(api.catalog.adminProperties.setSlug);
  const [slug, setSlugValue] = useState(property.slug);
  const save = useVillaFormSaver(onDirtyChange);

  return (
    <Section title="Web address" description="The villa page lives at /rooms/<web address>. Lowercase letters, numbers and dashes.">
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
          onChange={save.markEdited}
          onSubmit={(event) => {
            event.preventDefault();
            void save.run(async () => {
              const savedSlug = await setSlug({ propertyId: property._id, slug });
              setSlugValue((current) => current === slug ? savedSlug : current);
            });
          }}
        >
          <Field label="Web address" htmlFor="pr-slug" className="min-w-60 flex-1">
            <Input id="pr-slug" value={slug} onChange={(event) => setSlugValue(event.target.value)} required />
          </Field>
          <SaveBar save={save} compact />
        </form>
      )}
    </Section>
  );
}
