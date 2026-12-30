import { usePaginatedQuery } from "convex/react";
import { makeFunctionReference, type PaginationOptions, type PaginationResult } from "convex/server";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { staffDateTime } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format";
import { personLabel } from "./person-label";
import { massageRuleText } from "./massage-rules";

export type HistoryEntry = Doc<"recordChanges">;
// Explicit references until the parent runs local codegen; no untyped generated API cast.
const listHistory = makeFunctionReference<
  "query",
  {
    entityType: string;
    entityId?: string;
    paginationOpts: PaginationOptions;
  },
  PaginationResult<HistoryEntry>
>("settings/recordHistory:list");
const listRecords = makeFunctionReference<
  "query",
  {
    propertyId?: Id<"properties">;
    paginationOpts: PaginationOptions;
  },
  PaginationResult<Doc<"configurationHistoryIndex">>
>("settings/configurationHistory:records");

const LABELS: Record<string, string> = {
  businessName: "Business name",
  tagline: "Tagline",
  contactEmail: "Contact email",
  contactPhone: "Contact phone",
  whatsapp: "WhatsApp",
  lineId: "LINE ID",
  lineUrl: "LINE link",
  address: "Address",
  currency: "Currency",
  timezone: "Time zone",
  checkInTime: "Check-in time",
  checkOutTime: "Check-out time",
  cancellationPolicy: "Cancellation policy",
  siteMode: "Site mode (demo or live)",
  allInRates: "Nightly rates include VAT and service charge",
  guestFaq: "FAQ page",
  guestPolicyPanels: "Good to know panels",
  // Settings › Guest payments switches.
  stayGuestTransfer: "Bank transfer for stays",
  guestOrderPay: "Guests pay bills online",
  guestPayPages: "Private pay pages for bills",
  stripeHostedCard: "Card for guests",
  stripeHostedPromptPay: "Thai QR through Stripe",
  stripeEmbeddedPromptPay: "Our own Thai QR screen on bills",
  rememberGuestDetails: "Remember guest details",
  chatReplyLimits: "Reply limits",
  web: "Website visitors", line: "LINE", facebook: "Facebook Messenger", instagram: "Instagram", perChat: "Per chat",
  bookingRules: "Booking rules",
  unpaidHoldMinutes: "Unpaid hold (minutes)",
  chatQuoteValidityMinutes: "Chat summary validity (minutes)",
  preArrivalDaysBefore: "Pre-arrival email days before check-in",
  reviewDaysAfter: "Review email days after check-out",
  minNights: "Minimum nights",
  maxAdvanceDays: "Maximum advance booking days",
  sameDayCutoff: "Same-day booking cutoff",
  guestBookingsPerHour: "Bookings per guest an hour",
  siteBookingsPerHour: "Bookings across the site an hour",
  beds: "Beds",
  whenBedsFull: "When beds are full",
  firstPlace: "First place offered",
  ai: "AI preferences",
  tone: "Tone",
  maxWords: "Maximum words",
  fastReplies: "Fast replies",
  staffReplyHours: "Callback time (hours)",
  email: "Email preferences",
  fromName: "Sender name",
  ownerNotificationEmail: "Notification email",
  footer: "Email footer",
  slug: "Slug",
  name: "Name",
  description: "Description",
  pricePerNight: "Price per night",
  rangedPrice: "Nightly price range",
  maxGuests: "Maximum guests",
  deskExtraGuests: "Extra guests staff can add",
  bedrooms: "Bedrooms",
  bathrooms: "Bathrooms",
  area: "Area",
  images: "Photos",
  amenities: "Amenities",
  tourRoomIds: "Tour order",
  directDiscountPercent: "Direct discount (%)",
  status: "Status",
  translations: "Translations",
  locale: "Language",
  imagePath: "Panorama",
  hotspots: "Hotspots",
  label: "Label",
  targetRoomSlug: "Destination",
  position: "Position",
  platform: "Booking platform",
  nightlyRate: "Nightly rate",
  url: "Listing link",
  date: "Date",
  override: "Date override",
  shifts: "Shifts",
  breaks: "Breaks",
  note: "Note",
  workingHours: "Weekly shifts",
  effectiveFrom: "Applies from",
  weekday: "Weekday",
  start: "Start",
  end: "End",
  scope: "Scope",
  role: "Role",
  hireDate: "Hire date",
  color: "Calendar color",
  calendarColor: "Calendar color",
  staffId: "Staff reference",
  propertyId: "Villa reference",
  reason: "Reason",
  staffName: "Staff member",
  staffIds: "Assigned staff references",
  archivedServiceIds: "Service assignments retained at archive",
  hasPhoto: "Has photo",
  photoChanged: "Photo changed",
  category: "Category",
  durationMin: "Duration (minutes)",
  options: "Durations & prices",
  bufferMin: "Turnaround (minutes)",
  usesBed: "Uses a bed",
  price: "Price",
  // Spa add-ons (entityType serviceAddOn).
  extraMin: "Extra time (minutes)",
  categories: "Whole categories",
  services: "Single services",
  // Marketing campaigns, links and coupons (Release 3a).
  source: "Source",
  medium: "Medium",
  startsOn: "Starts",
  endsOn: "Ends",
  budget: "Budget",
  notes: "Notes",
  campaign: "Campaign",
  placement: "Placement",
  destination: "Opens",
  coupon: "Coupon",
  entry: "Entry",
  code: "Code",
  version: "Version",
  benefit: "Discount",
  propertySlugs: "Villas",
  // Shop W12a: what a coupon version covers besides stays, and the branches it is limited to (names).
  eligibleKinds: "Items",
  branches: "Branches",
  bookFrom: "Book from",
  bookTo: "Book until",
  stayFrom: "Stay from",
  stayTo: "Stay until",
  minEligibleSubtotal: "Minimum spend",
  maxSaving: "Maximum saving",
  usageLimit: "Usage limit",
  discountBudget: "Discount budget",
  terms: "Terms",
  // Stock settings, per branch.
  sellMode: "Stock mode",
  countRecountUnits: "Recount rule",
  morningDigest: "Morning stock digest",
};
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const KINDS: Record<string, string> = {
  created: "Created",
  updated: "Updated",
  edited: "Edited",
  archived: "Archived",
  removed: "Removed",
  deleted: "Deleted",
  restored: "Configuration restored",
  day_updated: "Date plan changed",
  day_reset: "Date reset to weekly default",
  day_undone: "Date change undone",
  pattern_updated: "Weekly default changed",
  pattern_undone: "Weekly default change undone",
  ota_rate_updated: "OTA rate changed",
  ota_rate_removed: "OTA rate removed",
  status_changed: "Status changed",
  version_added: "New version saved",
  sell_mode_changed: "Stock mode changed",
  count_rule_changed: "Recount rule changed",
  morning_digest_changed: "Morning stock digest changed",
  supplies: "Supplies used changed",
  unarchived: "Restored",
};
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
// Satang amounts; every recorded `price` (services, appointments, add-ons) is satang too.
const BAHT_FIELDS = new Set(["budget", "minEligibleSubtotal", "maxSaving", "discountBudget", "price"]);
const COUPON_ITEMS: Record<string, string> = { service: "Services", addon: "Stay add-ons", product: "Products" };
const SELL_MODES: Record<string, string> = { off: "Off", warn: "Warn", block: "Block" };
const DESTINATIONS: Record<string, string> = { home: "Home", booking: "Booking", villa: "Villa page", experiences: "Experiences", chat: "Chat", services: "Spa menu" };
const baht = (amount: unknown) => {
  const value = Number(amount);
  return Number.isFinite(value) ? formatMoney(value, "THB") : "—";
};
function display(value: unknown, field: string): string {
  if (field === "calendarColor") return typeof value === "string" && value ? value[0].toUpperCase() + value.slice(1) : "Automatic";
  if (value === null || value === undefined) return field === "override" ? "Weekly default" : "Not set";
  const massageRule = massageRuleText(field, value);
  if (massageRule) return massageRule;
  if (BAHT_FIELDS.has(field) && typeof value === "number") return baht(value);
  if (field === "benefit") {
    const benefit = object(value);
    return benefit.kind === "percent" ? `${Number(benefit.percent) / 100}% off` : `${baht(benefit.amount)} off`;
  }
  if (field === "destination") {
    const destination = object(value);
    return [DESTINATIONS[String(destination.kind)] ?? "Page", destination.propertySlug].filter(Boolean).join(" · ");
  }
  if (field === "weekday" && typeof value === "number") return DAYS[value] ?? "Unknown weekday";
  if (field === "eligibleKinds" && typeof value === "string") return COUPON_ITEMS[value] ?? value;
  if (field === "sellMode" && typeof value === "string") return SELL_MODES[value] ?? value;
  if (field === "morningDigest" && typeof value === "boolean") return value ? "On" : "Off";
  if ((field === "start" || field === "end") && typeof value === "number")
    return `${staffDateTime(value)} (Bangkok)`;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field === "options" && Array.isArray(value)) {
    return value.map((option) => `${object(option).durationMin} min · ${baht(object(option).price)}`).join("; ") || "None";
  }
  if (Array.isArray(value)) {
    if (!value.length) return "None";
    return value.map((item) => display(item, field)).join("; ");
  }
  if (typeof value === "object") {
    const row = object(value);
    if (typeof row.roomAuditPreview === "string" && typeof row.auditBytes === "number" && typeof row.auditSha256 === "string") {
      return `${row.roomAuditPreview} · ${row.auditBytes.toLocaleString("en-US")} bytes · SHA-256 ${row.auditSha256}`;
    }
    if (typeof row.start === "string" && typeof row.end === "string") {
      return `${typeof row.weekday === "number" ? `${DAYS[row.weekday]} ` : ""}${row.start}–${row.end}${row.label ? ` (${row.label})` : ""}`;
    }
    if (typeof row.targetRoomSlug === "string")
      return `${row.label} → ${row.targetRoomSlug}${Array.isArray(row.position) ? ` (${row.position.join(", ")})` : ""}`;
    return (
      Object.entries(row)
        .filter(([key]) => LABELS[key])
        .map(([key, item]) => `${LABELS[key]}: ${display(item, key)}`)
        .join(" · ") || "Not set"
    );
  }
  if (field === "images" || field === "imagePath") {
    const path = String(value).split("?")[0];
    return path.split("/").pop() || "Image";
  }
  return value === "" ? "Blank" : String(value);
}
export function historyChanges(entry: Pick<HistoryEntry, "before" | "after">) {
  const before = object(entry.before),
    after = object(entry.after);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => LABELS[field] && JSON.stringify(before[field]) !== JSON.stringify(after[field]))
    .map((field) => ({ field, label: LABELS[field], before: display(before[field], field), after: display(after[field], field) }));
}

export function RecordHistoryPanel({
  entityType,
  entityId,
  title = "History",
  onRestore,
  restoreLabel = "Restore to before this",
  disabled = false,
}: {
  entityType: string;
  entityId?: string;
  title?: string;
  /** Shows one restore button per change, which puts the record back as it was before it. */
  onRestore?: (entry: HistoryEntry, side: "before" | "after") => Promise<void>;
  restoreLabel?: string;
  disabled?: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(listHistory, { entityType, entityId }, { initialNumItems: 10 });
  return (
    <section aria-label={title} className="min-w-0 space-y-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="text-xs text-muted-foreground">History begins with changes recorded now. Earlier edits were not recorded.</p>
      {status === "LoadingFirstPage" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading history…
        </p>
      ) : !results.length ? (
        <p className="text-sm text-muted-foreground">No recorded changes yet.</p>
      ) : null}
      <ol className="divide-y divide-border">
        {results.map((entry) => (
          <li key={entry._id} className="space-y-2 py-3 first:pt-0">
            <p className="text-sm font-medium text-foreground">{KINDS[entry.kind] ?? "Record changed"}</p>
            <p className="break-words text-xs text-muted-foreground">
              {personLabel(entry.actor)} · Recorded <time dateTime={new Date(entry.recordedAt).toISOString()}>{staffDateTime(entry.recordedAt)}</time>
            </p>
            <p className="text-xs text-muted-foreground">
              Effective {staffDateTime(entry.effectiveAt)} (Bangkok)
            </p>
            {entry.reason ? <p className="break-words text-sm text-muted-foreground">{entry.reason}</p> : null}
            <dl className="grid gap-2 text-sm">
              {historyChanges(entry).map((change) => (
                <div key={change.field} className="min-w-0">
                  <dt className="font-medium text-foreground">{change.label}</dt>
                  <dd className="whitespace-pre-wrap break-words text-muted-foreground">
                    <span>{change.before}</span> <span aria-label="changed to">→</span> <span className="text-foreground">{change.after}</span>
                  </dd>
                </div>
              ))}
            </dl>
            {/* "After this change" is the next change's "before", so one button per change covers both. */}
            {onRestore && entry.before ? (
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void onRestore(entry, "before")}>
                {restoreLabel}
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button type="button" variant="outline" size="sm" disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>
          {status === "LoadingMore" ? "Loading…" : "Load older changes"}
        </Button>
      ) : null}
    </section>
  );
}

/** Closed history sections do not subscribe to their nested pages. */
export function HistoryDisclosure({ label = "History", hint, children }: { label?: string; hint?: string; children: ReactNode }) {
  return (
    <Disclosure label={label} hint={hint} lazy="while-open" className="border-t border-border" contentClassName="space-y-3">
      {children}
    </Disclosure>
  );
}

/** Tombstone discovery remains usable after rows and their editor routes have disappeared. */
export function ConfigurationHistoryRecords({ propertyId }: { propertyId?: Id<"properties"> }) {
  const { results, status, loadMore } = usePaginatedQuery(listRecords, propertyId ? { propertyId } : {}, { initialNumItems: 10 });
  return (
    <section className="space-y-3" aria-label={propertyId ? "Room history" : "Deleted villa history"}>
      <h3 className="text-sm font-semibold">{propertyId ? "Room history, including removed rooms" : "Deleted villas"}</h3>
      {status === "LoadingFirstPage" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading records…
        </p>
      ) : !results.length ? (
        <p className="text-sm text-muted-foreground">No retained records yet. History begins with changes recorded now.</p>
      ) : null}
      {results.map((row) => (
        <HistoryDisclosure key={row._id} label={`${row.name} · ${row.entityType === "room" ? "Room" : "Villa"}${row.deleted ? " · Deleted" : ""}`}>
          <RecordHistoryPanel entityType={row.entityType} entityId={row.entityId} title={`${row.name} history`} />
          {row.entityType === "property" ? <ConfigurationHistoryRecords propertyId={row.propertyId} /> : null}
        </HistoryDisclosure>
      ))}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button type="button" size="sm" variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>
          Load more records
        </Button>
      ) : null}
    </section>
  );
}
