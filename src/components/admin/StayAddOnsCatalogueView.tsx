import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import {
  stayAddOnQuestionCatalog,
  type IntakePreference,
  type IntakePreferences,
} from "convex/shared/intakeCatalog";
import { MAX_PRICE } from "convex/shared/orderMath";
import {
  activeStayAddOnQuestionCount,
  DEFAULT_STAY_ADD_ON_CURRENCY,
  DEFAULT_STAY_ADD_ON_NOTICE_HOURS,
  isPerGuestChargeUnit,
  STAY_ADD_ON_CHARGE_UNIT_LABELS,
  STAY_ADD_ON_CHARGE_UNIT_OPTIONS,
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_MAX_LIMIT,
  STAY_ADD_ON_NAME_MAX,
  STAY_ADD_ON_NOTICE_HOURS,
  type StayAddOnChargeUnit,
  type StayAddOnMaxScope,
  type StayAddOnPropertyScope,
} from "convex/shared/stayAddOns";
import {
  Archive,
  ChevronRight,
  Gift,
  Info,
  Plus,
  RotateCcw,
} from "lucide-react";
import { useId, useMemo, useState, type FormEvent } from "react";
import { PhotoPickerButton } from "@/components/admin/PhotoPickerButton";
import { HistoryDisclosure } from "@/components/admin/RecordHistoryPanel";
import { personLabel } from "@/components/admin/person-label";
import { usePhotoDraft } from "@/components/admin/usePhotoDraft";
import { usePhotoUpload } from "@/components/admin/usePhotoUpload";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SaveStatus, useSaveStatus } from "@/components/ui/save-status";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";

type StayAddOn = Doc<"stayAddOns">;
type VatProfile = StayAddOn["vatProfile"];
type CatalogueProperty = {
  _id: Id<"properties">;
  name: string;
  slug: string;
  status: "active" | "draft" | "archived";
};

type AddOnFormDraft = {
  name: string;
  description: string;
  priceText: string;
  chargeUnit: StayAddOnChargeUnit;
  vatProfile: VatProfile;
  noticeHours: number;
  maxScope: StayAddOnMaxScope;
  maxPerStayText: string;
  maxByPropertyText: Record<string, string>;
  propertyScope: StayAddOnPropertyScope;
  propertyIds: Id<"properties">[];
  requiresConfirmation: boolean;
  questionPreferences: IntakePreferences;
};

type UpdatePayload = {
  name?: string;
  description?: string;
  imageStorageId?: Id<"_storage"> | null;
  price?: number;
  chargeUnit?: StayAddOnChargeUnit;
  vatProfile?: VatProfile;
  noticeHours?: number;
  maxScope?: StayAddOnMaxScope;
  maxPerStay?: number | null;
  maxByPropertyId?: Record<Id<"properties">, number> | null;
  propertyScope?: StayAddOnPropertyScope;
  propertyIds?: Id<"properties">[];
  requiresConfirmation?: boolean;
  questionPreferences?: IntakePreferences;
};

const D1_PERK_NOTE =
  "Airport pickup and late check-out aren't add-ons. Direct stays get them free: pickup from Samui airport for 3+ nights, and late check-out until 14:00. Paid rides are the Airport Transfer service in Staff bookings › Services.";

const HISTORY_KINDS: Record<string, string> = {
  created: "Created",
  updated: "Updated",
  archived: "Archived",
  restored: "Restored",
};

const HISTORY_FIELD_LABELS: Record<string, string> = {
  name: "Name",
  description: "What guests get",
  hasPhoto: "Photo",
  price: "Price",
  chargeUnit: "Charged",
  vatProfile: "VAT",
  noticeHours: "Notice",
  maxScope: "Maximum",
  maxPerStay: "Maximum per stay",
  maxByPropertyId: "Maximum per villa",
  propertyScope: "Villas",
  propertyIds: "Selected villas",
  requiresConfirmation: "Needs staff to confirm",
  questionPreferences: "Questions to the guest",
  status: "Status",
};

function satangToInputText(satang: number): string {
  const baht = satang / 100;
  return Number.isInteger(baht) ? String(baht) : baht.toFixed(2);
}

function parsePriceToSatang(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return { ok: false, error: "Enter a price." };
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, error: "Enter a valid price in baht (up to 2 decimals)." };
  }
  const satang = Math.round(Number(cleaned) * 100);
  if (!Number.isSafeInteger(satang) || satang < 0 || satang > MAX_PRICE) {
    return {
      ok: false,
      error: `Price must be between ฿0 and ${formatMoney(MAX_PRICE, DEFAULT_STAY_ADD_ON_CURRENCY)}.`,
    };
  }
  return { ok: true, value: satang };
}

function parsePositiveLimit(raw: string, label: string): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number between 1 and ${STAY_ADD_ON_MAX_LIMIT}.` };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > STAY_ADD_ON_MAX_LIMIT) {
    return { ok: false, error: `${label} must be between 1 and ${STAY_ADD_ON_MAX_LIMIT}.` };
  }
  return { ok: true, value: n };
}

function draftFromItem(item: StayAddOn, properties: CatalogueProperty[]): AddOnFormDraft {
  const maxByPropertyText: Record<string, string> = {};
  for (const prop of properties) {
    const val = item.maxByPropertyId?.[prop._id];
    maxByPropertyText[prop._id] = val !== undefined ? String(val) : "";
  }
  if (item.maxByPropertyId) {
    for (const [id, val] of Object.entries(item.maxByPropertyId)) {
      maxByPropertyText[id] = String(val);
    }
  }
  return {
    name: item.name,
    description: item.description,
    priceText: satangToInputText(item.price),
    chargeUnit: item.chargeUnit,
    vatProfile: item.vatProfile,
    noticeHours: item.noticeHours,
    maxScope: item.maxScope,
    maxPerStayText: item.maxPerStay !== undefined ? String(item.maxPerStay) : "1",
    maxByPropertyText,
    propertyScope: item.propertyScope,
    propertyIds: [...item.propertyIds],
    requiresConfirmation: item.requiresConfirmation,
    questionPreferences: { ...item.questionPreferences },
  };
}

function emptyDraft(properties: CatalogueProperty[]): AddOnFormDraft {
  return {
    name: "",
    description: "",
    priceText: "0",
    chargeUnit: "per_stay",
    vatProfile: "standard",
    noticeHours: DEFAULT_STAY_ADD_ON_NOTICE_HOURS,
    maxScope: "none",
    maxPerStayText: "1",
    maxByPropertyText: Object.fromEntries(properties.map((p) => [p._id, "1"])),
    propertyScope: "all",
    propertyIds: [],
    requiresConfirmation: false,
    questionPreferences: {},
  };
}

function villasSummary(item: StayAddOn, propertyNames: ReadonlyMap<string, string>): string {
  if (item.propertyScope === "all") return "All villas";
  const names = item.propertyIds.map((id) => propertyNames.get(id) ?? "Villa");
  if (names.length === 0) return "Selected villas";
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function maxBadgeLabel(item: StayAddOn, propertyNames: ReadonlyMap<string, string>): string | null {
  if (item.maxScope === "per_stay" && item.maxPerStay !== undefined) {
    return `Max ${item.maxPerStay}`;
  }
  if (item.maxScope === "per_property" && item.maxByPropertyId) {
    const entries = Object.entries(item.maxByPropertyId);
    if (entries.length === 1) {
      const [id, limit] = entries[0];
      return `Max ${limit} in ${propertyNames.get(id) ?? "villa"}`;
    }
    if (entries.length > 1) return "Per-villa max";
  }
  return null;
}

function AddOnThumb({
  imageUrl,
  name,
  archived = false,
  className,
}: {
  imageUrl?: string;
  name: string;
  archived?: boolean;
  className?: string;
}) {
  if (imageUrl) {
    return (
      // eslint-disable-next-line react-app/no-raw-img
      <img
        src={imageUrl}
        alt={name ? `Photo of ${name}` : "Stay add-on photo"}
        className={cn("size-10 shrink-0 rounded-lg border border-border bg-muted object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {archived ? <Archive className="size-4" /> : <Gift className="size-4" />}
    </span>
  );
}

function formatHistoryFieldValue(
  field: string,
  value: unknown,
  propertyNames: ReadonlyMap<string, string>,
): string {
  if (value === null || value === undefined) return "Not set";
  if (field === "price" && typeof value === "number") {
    return formatMoney(value, DEFAULT_STAY_ADD_ON_CURRENCY);
  }
  if (field === "chargeUnit" && typeof value === "string") {
    return STAY_ADD_ON_CHARGE_UNIT_LABELS[value as StayAddOnChargeUnit] ?? value;
  }
  if (field === "vatProfile") {
    return value === "exempt" ? "VAT exempt" : "Standard VAT (7% included)";
  }
  if (field === "noticeHours" && typeof value === "number") {
    return `${value} hours`;
  }
  if (field === "maxScope") {
    if (value === "none") return "No limit";
    if (value === "per_stay") return "Per stay";
    if (value === "per_property") return "Per villa type";
  }
  if (field === "propertyScope") {
    return value === "selected" ? "Only some" : "All villas";
  }
  if (field === "propertyIds" && Array.isArray(value)) {
    if (!value.length) return "All villas";
    return value.map((id) => propertyNames.get(String(id)) ?? String(id)).join(", ");
  }
  if (field === "maxByPropertyId" && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) return "Not set";
    return entries.map(([id, limit]) => `${propertyNames.get(id) ?? id}: ${limit}`).join(", ");
  }
  if (field === "questionPreferences" && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== "off");
    if (!entries.length) return "None";
    const labels = new Map(stayAddOnQuestionCatalog.map((q) => [q.key, q.label]));
    return entries.map(([k, v]) => `${labels.get(k) ?? k}: ${String(v)}`).join(", ");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value === "" ? "Blank" : String(value);
}

function StayAddOnHistoryPanel({
  stayAddOnId,
  title,
  propertyNames,
}: {
  stayAddOnId: Id<"stayAddOns">;
  title: string;
  propertyNames: ReadonlyMap<string, string>;
}) {
  const entries = useQuery(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId });

  return (
    <section aria-label={title} className="min-w-0 space-y-3 pt-2">
      <h4 className="text-sm font-semibold text-foreground">{title}</h4>
      {entries === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading history…
        </p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recorded changes yet.</p>
      ) : (
        <ol className="divide-y divide-border">
          {entries.map((entry) => {
            const before = (entry.before && typeof entry.before === "object" ? entry.before : {}) as Record<string, unknown>;
            const after = (entry.after && typeof entry.after === "object" ? entry.after : {}) as Record<string, unknown>;
            const changedFields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
              (field) =>
                HISTORY_FIELD_LABELS[field] &&
                JSON.stringify(before[field]) !== JSON.stringify(after[field]),
            );
            return (
              <li key={entry._id} className="space-y-1.5 py-3 first:pt-0">
                <p className="text-sm font-medium text-foreground">
                  {HISTORY_KINDS[entry.kind] ?? "Updated"}
                </p>
                <p className="break-words text-xs text-muted-foreground">
                  {personLabel(entry.actor)} ·{" "}
                  <time dateTime={new Date(entry.recordedAt).toISOString()}>
                    {staffDateTime(entry.recordedAt)}
                  </time>
                </p>
                {changedFields.length > 0 ? (
                  <dl className="grid gap-1.5 text-xs">
                    {changedFields.map((field) => (
                      <div key={field} className="min-w-0">
                        <dt className="font-medium text-foreground">{HISTORY_FIELD_LABELS[field]}</dt>
                        <dd className="break-words text-muted-foreground">
                          {entry.kind === "created" ? (
                            <span className="text-foreground">
                              {formatHistoryFieldValue(field, after[field], propertyNames)}
                            </span>
                          ) : (
                            <>
                              <span>{formatHistoryFieldValue(field, before[field], propertyNames)}</span>{" "}
                              <span aria-label="changed to">→</span>{" "}
                              <span className="text-foreground">
                                {formatHistoryFieldValue(field, after[field], propertyNames)}
                              </span>
                            </>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function StayAddOnFieldsForm({
  draft,
  properties,
  isNew,
  disabled,
  fieldPrefix,
  validationError,
  onNameChange,
  onNameCommit,
  onDescriptionChange,
  onDescriptionCommit,
  onPriceChange,
  onPriceCommit,
  onChargeUnitChange,
  onVatChange,
  onNoticeChange,
  onMaxScopeChange,
  onMaxPerStayChange,
  onMaxPerStayCommit,
  onMaxByPropertyChange,
  onMaxByPropertyCommit,
  onPropertyScopeChange,
  onToggleProperty,
  onRequiresConfirmationChange,
  onQuestionChange,
  photoControl,
}: {
  draft: AddOnFormDraft;
  properties: CatalogueProperty[];
  isNew: boolean;
  disabled: boolean;
  fieldPrefix: string;
  validationError: string;
  onNameChange: (value: string) => void;
  onNameCommit?: () => void;
  onDescriptionChange: (value: string) => void;
  onDescriptionCommit?: () => void;
  onPriceChange: (value: string) => void;
  onPriceCommit?: () => void;
  onChargeUnitChange: (unit: StayAddOnChargeUnit) => void;
  onVatChange: (vat: VatProfile) => void;
  onNoticeChange: (hours: number) => void;
  onMaxScopeChange: (scope: StayAddOnMaxScope) => void;
  onMaxPerStayChange: (value: string) => void;
  onMaxPerStayCommit?: () => void;
  onMaxByPropertyChange: (propertyId: Id<"properties">, value: string) => void;
  onMaxByPropertyCommit?: () => void;
  onPropertyScopeChange: (scope: StayAddOnPropertyScope) => void;
  onToggleProperty: (propertyId: Id<"properties">, checked: boolean) => void;
  onRequiresConfirmationChange: (checked: boolean) => void;
  onQuestionChange: (key: string, pref: IntakePreference) => void;
  photoControl: React.ReactNode;
}) {
  const parsedPrice = parsePriceToSatang(draft.priceText);
  const previewPrice = parsedPrice.ok
    ? `${formatMoney(parsedPrice.value, DEFAULT_STAY_ADD_ON_CURRENCY)} ${STAY_ADD_ON_CHARGE_UNIT_LABELS[draft.chargeUnit]}`
    : `— ${STAY_ADD_ON_CHARGE_UNIT_LABELS[draft.chargeUnit]}`;

  const eligiblePropertiesForMax = useMemo(
    () =>
      draft.propertyScope === "selected"
        ? properties.filter((p) => draft.propertyIds.includes(p._id))
        : properties,
    [draft.propertyIds, draft.propertyScope, properties],
  );

  return (
    <div className="grid min-w-0 gap-5">
      {validationError ? (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {validationError}
        </p>
      ) : null}

      <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${fieldPrefix}-name`}>Name</Label>
          <Input
            id={`${fieldPrefix}-name`}
            name="name"
            value={draft.name}
            maxLength={STAY_ADD_ON_NAME_MAX}
            disabled={disabled}
            required
            placeholder="e.g. Celebration set"
            autoComplete="off"
            onChange={(event) => onNameChange(event.target.value)}
            onBlur={() => onNameCommit?.()}
            onKeyDown={(event) => {
              if (!isNew && event.key === "Enter") {
                event.preventDefault();
                onNameCommit?.();
              }
            }}
          />
        </div>
        <div className="grid min-w-0 justify-items-start gap-1.5">
          <span className="text-sm font-medium">Photo (optional)</span>
          {photoControl}
        </div>
      </div>

      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${fieldPrefix}-desc`}>What guests get</Label>
        <Textarea
          id={`${fieldPrefix}-desc`}
          name="description"
          rows={2}
          value={draft.description}
          maxLength={STAY_ADD_ON_DESCRIPTION_MAX}
          disabled={disabled}
          placeholder="Flowers, balloons and a small cake, set up in your villa by 14:00 on the day you choose."
          onChange={(event) => onDescriptionChange(event.target.value)}
          onBlur={() => onDescriptionCommit?.()}
        />
        <p className="text-xs text-muted-foreground">
          Name and description are typed in English, like service names.
        </p>
      </div>

      <div className="grid min-w-0 max-w-xs gap-1.5">
        <Label htmlFor={`${fieldPrefix}-price`}>Price</Label>
        <div className="relative flex items-center">
          <span
            aria-hidden
            className="pointer-events-none absolute left-3 text-sm font-medium text-muted-foreground"
          >
            ฿
          </span>
          <Input
            id={`${fieldPrefix}-price`}
            name="price"
            inputMode="decimal"
            value={draft.priceText}
            disabled={disabled}
            autoComplete="off"
            className="pl-7 tabular-nums"
            onChange={(event) => onPriceChange(event.target.value)}
            onBlur={() => onPriceCommit?.()}
            onKeyDown={(event) => {
              if (!isNew && event.key === "Enter") {
                event.preventDefault();
                onPriceCommit?.();
              }
            }}
          />
        </div>
      </div>

      <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
        <legend className="text-sm font-medium text-foreground">Charged</legend>
        <div className="flex flex-wrap gap-2">
          {STAY_ADD_ON_CHARGE_UNIT_OPTIONS.map((option) => {
            const selected = draft.chargeUnit === option.value;
            return (
              <label
                key={option.value}
                className={cn(
                  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                  selected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name={`${fieldPrefix}-charge-unit`}
                  value={option.value}
                  checked={selected}
                  onChange={() => onChargeUnitChange(option.value)}
                  className="sr-only"
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          Guests see: <strong className="font-semibold text-foreground tabular-nums">{previewPrice}</strong>
        </p>
        {isPerGuestChargeUnit(draft.chargeUnit) ? (
          <p className="text-xs text-muted-foreground">
            Per guest counts every guest, children included.
          </p>
        ) : null}
      </fieldset>

      <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
        <legend className="text-sm font-medium text-foreground">VAT</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              { value: "standard", label: "Standard VAT · 7% included" },
              { value: "exempt", label: "VAT exempt" },
            ] as const
          ).map((option) => {
            const selected = draft.vatProfile === option.value;
            return (
              <label
                key={option.value}
                className={cn(
                  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                  selected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name={`${fieldPrefix}-vat`}
                  value={option.value}
                  checked={selected}
                  onChange={() => onVatChange(option.value)}
                  className="sr-only"
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          The same choice as products. The receipt prints the matching VAT line.
        </p>
      </fieldset>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${fieldPrefix}-notice`}>Notice</Label>
          <SelectField
            id={`${fieldPrefix}-notice`}
            name="noticeHours"
            aria-label="Notice"
            value={String(draft.noticeHours)}
            disabled={disabled}
            onValueChange={(value) => onNoticeChange(Number(value))}
            options={STAY_ADD_ON_NOTICE_HOURS.map((hours) => ({
              value: String(hours),
              label: `${hours} hours`,
            }))}
          />
          <p className="text-xs text-muted-foreground">
            Counted back from 14:00 on the day. Later than that, guests ask in Chat and the desk adds it.
          </p>
        </div>

        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${fieldPrefix}-max-scope`}>Maximum</Label>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <SelectField
                id={`${fieldPrefix}-max-scope`}
                name="maxScope"
                aria-label="Maximum"
                value={draft.maxScope}
                disabled={disabled}
                onValueChange={(value) => onMaxScopeChange(value as StayAddOnMaxScope)}
                options={[
                  { value: "none", label: "No limit" },
                  { value: "per_stay", label: "Per stay" },
                  { value: "per_property", label: "Per villa type" },
                ]}
              />
            </div>
            {draft.maxScope === "per_stay" ? (
              <Input
                id={`${fieldPrefix}-max-stay`}
                aria-label="Maximum per stay"
                inputMode="numeric"
                value={draft.maxPerStayText}
                disabled={disabled}
                className="w-20 shrink-0 tabular-nums"
                onChange={(event) => onMaxPerStayChange(event.target.value)}
                onBlur={() => onMaxPerStayCommit?.()}
                onKeyDown={(event) => {
                  if (!isNew && event.key === "Enter") {
                    event.preventDefault();
                    onMaxPerStayCommit?.();
                  }
                }}
              />
            ) : null}
          </div>
          {draft.maxScope === "per_property" ? (
            eligiblePropertiesForMax.length === 0 ? (
              <p className="text-xs text-muted-foreground">Select at least one villa below to set limits.</p>
            ) : (
              <div className="mt-1 grid min-w-0 gap-2 rounded-lg border border-border bg-muted/30 p-2.5">
                {eligiblePropertiesForMax.map((property) => (
                  <div key={property._id} className="flex min-w-0 items-center justify-between gap-2">
                    <label
                      htmlFor={`${fieldPrefix}-max-prop-${property._id}`}
                      className="min-w-0 flex-1 text-xs font-medium text-foreground"
                    >
                      {property.name}
                    </label>
                    <Input
                      id={`${fieldPrefix}-max-prop-${property._id}`}
                      inputMode="numeric"
                      aria-label={`Maximum for ${property.name}`}
                      value={draft.maxByPropertyText[property._id] ?? ""}
                      placeholder="1"
                      disabled={disabled}
                      className="h-8 w-20 shrink-0 tabular-nums"
                      onChange={(event) => onMaxByPropertyChange(property._id, event.target.value)}
                      onBlur={() => onMaxByPropertyCommit?.()}
                      onKeyDown={(event) => {
                        if (!isNew && event.key === "Enter") {
                          event.preventDefault();
                          onMaxByPropertyCommit?.();
                        }
                      }}
                    />
                  </div>
                ))}
              </div>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              Use per villa type when capacity differs by villa (for example, extra beds).
            </p>
          )}
        </div>
      </div>

      <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
        <legend className="text-sm font-medium text-foreground">Villas</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              { value: "all", label: "All villas" },
              { value: "selected", label: "Only some" },
            ] as const
          ).map((option) => {
            const selected = draft.propertyScope === option.value;
            return (
              <label
                key={option.value}
                className={cn(
                  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                  selected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name={`${fieldPrefix}-villas`}
                  value={option.value}
                  checked={selected}
                  onChange={() => onPropertyScopeChange(option.value)}
                  className="sr-only"
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
        {draft.propertyScope === "selected" ? (
          properties.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active villas found.</p>
          ) : (
            <div className="grid min-w-0 gap-1.5 rounded-lg border border-border p-2.5 sm:grid-cols-2">
              {properties.map((property) => {
                const checked = draft.propertyIds.includes(property._id);
                return (
                  <label
                    key={property._id}
                    className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted pointer-coarse:min-h-11"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => onToggleProperty(property._id, event.target.checked)}
                      className="size-4 shrink-0 accent-foreground"
                    />
                    <span className="min-w-0 break-words">{property.name}</span>
                  </label>
                );
              })}
            </div>
          )
        ) : null}
      </fieldset>

      <div className="flex min-w-0 items-start justify-between gap-4 rounded-lg border border-border bg-muted/20 p-3">
        <label htmlFor={`${fieldPrefix}-confirm`} className="grid min-w-0 cursor-pointer gap-0.5">
          <span className="text-sm font-medium text-foreground">Needs staff to confirm</span>
          <span className="text-xs text-muted-foreground">
            Guests send a request. When you confirm, they get a pay link. No money moves before that.
          </span>
        </label>
        <Switch
          id={`${fieldPrefix}-confirm`}
          checked={draft.requiresConfirmation}
          disabled={disabled}
          onCheckedChange={onRequiresConfirmationChange}
        />
      </div>

      <fieldset className="grid min-w-0 gap-2.5" disabled={disabled}>
        <legend className="text-sm font-medium text-foreground">Questions to the guest</legend>
        <p className="text-xs text-muted-foreground">
          Picked from the questions catalogue, which keeps answers private and deletes them on schedule. No custom questions.
        </p>
        <div className="divide-y divide-border rounded-lg border border-border">
          {stayAddOnQuestionCatalog.map((field) => {
            const pref: IntakePreference = draft.questionPreferences[field.key] ?? "off";
            const enabled = pref !== "off";
            return (
              <div
                key={field.key}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) =>
                      onQuestionChange(field.key, event.target.checked ? "optional" : "off")
                    }
                    className="mt-0.5 size-4 shrink-0 accent-foreground"
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-sm font-medium text-foreground">{field.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {field.choices ? field.choices.join(" · ") : field.purpose}
                    </span>
                  </span>
                </label>
                <div className="w-28 shrink-0">
                  <SelectField
                    aria-label={`${field.label} requirement`}
                    value={enabled ? pref : "optional"}
                    disabled={disabled || !enabled}
                    onValueChange={(value) => onQuestionChange(field.key, value as IntakePreference)}
                    options={[
                      { value: "optional", label: "Optional" },
                      { value: "required", label: "Required" },
                    ]}
                    className="h-8 text-xs"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

function StayAddOnEditorPanel({
  item,
  properties,
  propertyNames,
}: {
  item: StayAddOn;
  properties: CatalogueProperty[];
  propertyNames: ReadonlyMap<string, string>;
}) {
  const updateStayAddOn = useMutation(api.bookings.stayAddOns.updateStayAddOn);
  const archiveStayAddOn = useMutation(api.bookings.stayAddOns.archiveStayAddOn);
  const restoreStayAddOn = useMutation(api.bookings.stayAddOns.restoreStayAddOn);
  const uploadAndSave = usePhotoUpload();
  const saveStatus = useSaveStatus();
  const fieldPrefix = useId();

  const syncKey = `${item._id}:${item.revision ?? 0}:${item.updatedAt}:${properties.map((p) => p._id).join(",")}`;
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  const [draft, setDraft] = useState<AddOnFormDraft>(() => draftFromItem(item, properties));
  const [validationError, setValidationError] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  // Sync draft during render when server document changes (e.g. from Undo or another tab).
  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setDraft(draftFromItem(item, properties));
    setValidationError("");
    setArchiveConfirmOpen(false);
  }

  const isArchived = item.status === "archived";

  function savePatch(
    key: string,
    what: string,
    patch: UpdatePayload,
    revertPatch: UpdatePayload,
    revertDraft?: () => void,
  ) {
    setValidationError("");
    void saveStatus.run(
      async () => {
        await updateStayAddOn({ stayAddOnId: item._id, ...patch });
      },
      {
        key,
        what,
        undo: async () => {
          revertDraft?.();
          await updateStayAddOn({ stayAddOnId: item._id, ...revertPatch });
        },
      },
    );
  }

  function commitName() {
    const trimmed = draft.name.trim();
    if (!trimmed || trimmed.length > STAY_ADD_ON_NAME_MAX) {
      setValidationError(`Enter a name of 1–${STAY_ADD_ON_NAME_MAX} characters.`);
      return;
    }
    if (trimmed === item.name) {
      setValidationError("");
      return;
    }
    const previous = item.name;
    savePatch("name", "name", { name: trimmed }, { name: previous }, () =>
      setDraft((curr) => ({ ...curr, name: previous })),
    );
  }

  function commitDescription() {
    const trimmed = draft.description.trim();
    if (trimmed.length > STAY_ADD_ON_DESCRIPTION_MAX) {
      setValidationError(`Description must be at most ${STAY_ADD_ON_DESCRIPTION_MAX} characters.`);
      return;
    }
    if (trimmed === item.description) {
      setValidationError("");
      return;
    }
    const previous = item.description;
    savePatch("description", "description", { description: trimmed }, { description: previous }, () =>
      setDraft((curr) => ({ ...curr, description: previous })),
    );
  }

  function commitPrice() {
    const parsed = parsePriceToSatang(draft.priceText);
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }
    if (parsed.value === item.price) {
      setValidationError("");
      return;
    }
    const previous = item.price;
    savePatch("price", "price", { price: parsed.value }, { price: previous }, () =>
      setDraft((curr) => ({ ...curr, priceText: satangToInputText(previous) })),
    );
  }

  function handleChargeUnitChange(nextUnit: StayAddOnChargeUnit) {
    if (nextUnit === item.chargeUnit) return;
    const previous = item.chargeUnit;
    setDraft((curr) => ({ ...curr, chargeUnit: nextUnit }));
    savePatch("chargeUnit", "charge unit", { chargeUnit: nextUnit }, { chargeUnit: previous }, () =>
      setDraft((curr) => ({ ...curr, chargeUnit: previous })),
    );
  }

  function handleVatChange(nextVat: VatProfile) {
    if (nextVat === item.vatProfile) return;
    const previous = item.vatProfile;
    setDraft((curr) => ({ ...curr, vatProfile: nextVat }));
    savePatch("vatProfile", "VAT", { vatProfile: nextVat }, { vatProfile: previous }, () =>
      setDraft((curr) => ({ ...curr, vatProfile: previous })),
    );
  }

  function handleNoticeChange(nextHours: number) {
    if (nextHours === item.noticeHours) return;
    const previous = item.noticeHours;
    setDraft((curr) => ({ ...curr, noticeHours: nextHours }));
    savePatch("noticeHours", "notice window", { noticeHours: nextHours }, { noticeHours: previous }, () =>
      setDraft((curr) => ({ ...curr, noticeHours: previous })),
    );
  }

  function buildMaxByPropertyPayload(
    textMap: Record<string, string>,
    scope: StayAddOnPropertyScope,
    selectedIds: Id<"properties">[],
  ): { ok: true; value: Record<Id<"properties">, number> } | { ok: false; error: string } {
    const eligible = scope === "selected" ? properties.filter((p) => selectedIds.includes(p._id)) : properties;
    const result: Record<Id<"properties">, number> = {};
    for (const prop of eligible) {
      const raw = (textMap[prop._id] ?? "").trim();
      if (!raw) continue;
      const parsed = parsePositiveLimit(raw, `Maximum for ${prop.name}`);
      if (!parsed.ok) return parsed;
      result[prop._id] = parsed.value;
    }
    if (Object.keys(result).length === 0) {
      return { ok: false, error: "Enter a maximum for at least one villa." };
    }
    return { ok: true, value: result };
  }

  function handleMaxScopeChange(nextScope: StayAddOnMaxScope) {
    const prevScope = item.maxScope;
    const prevMaxPerStay = item.maxPerStay ?? null;
    const prevMaxByProp = item.maxByPropertyId ?? null;

    if (nextScope === "none") {
      setDraft((curr) => ({ ...curr, maxScope: "none" }));
      savePatch(
        "max",
        "maximum",
        { maxScope: "none", maxPerStay: null, maxByPropertyId: null },
        { maxScope: prevScope, maxPerStay: prevMaxPerStay, maxByPropertyId: prevMaxByProp },
      );
      return;
    }

    if (nextScope === "per_stay") {
      const parsed = parsePositiveLimit(draft.maxPerStayText || "1", "Maximum per stay");
      const limit = parsed.ok ? parsed.value : 1;
      setDraft((curr) => ({ ...curr, maxScope: "per_stay", maxPerStayText: String(limit) }));
      savePatch(
        "max",
        "maximum",
        { maxScope: "per_stay", maxPerStay: limit, maxByPropertyId: null },
        { maxScope: prevScope, maxPerStay: prevMaxPerStay, maxByPropertyId: prevMaxByProp },
      );
      return;
    }

    // per_property
    const eligible =
      draft.propertyScope === "selected"
        ? properties.filter((p) => draft.propertyIds.includes(p._id))
        : properties;
    if (eligible.length === 0) {
      setDraft((curr) => ({ ...curr, maxScope: "per_property" }));
      setValidationError("Select at least one villa to set per-villa maximums.");
      return;
    }
    const seededText: Record<string, string> = { ...draft.maxByPropertyText };
    const seededPayload: Record<Id<"properties">, number> = {};
    for (const prop of eligible) {
      const existingRaw = (seededText[prop._id] ?? "").trim();
      const parsed = existingRaw ? parsePositiveLimit(existingRaw, prop.name) : { ok: true as const, value: 1 };
      const value = parsed.ok ? parsed.value : 1;
      seededText[prop._id] = String(value);
      seededPayload[prop._id] = value;
    }
    setDraft((curr) => ({ ...curr, maxScope: "per_property", maxByPropertyText: seededText }));
    savePatch(
      "max",
      "maximum",
      { maxScope: "per_property", maxPerStay: null, maxByPropertyId: seededPayload },
      { maxScope: prevScope, maxPerStay: prevMaxPerStay, maxByPropertyId: prevMaxByProp },
    );
  }

  function commitMaxPerStay() {
    if (draft.maxScope !== "per_stay") return;
    const parsed = parsePositiveLimit(draft.maxPerStayText, "Maximum per stay");
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }
    if (parsed.value === item.maxPerStay) {
      setValidationError("");
      return;
    }
    const previous = item.maxPerStay ?? 1;
    savePatch(
      "max",
      "maximum per stay",
      { maxScope: "per_stay", maxPerStay: parsed.value },
      { maxScope: item.maxScope, maxPerStay: previous },
      () => setDraft((curr) => ({ ...curr, maxPerStayText: String(previous) })),
    );
  }

  function commitMaxByProperty() {
    if (draft.maxScope !== "per_property") return;
    const parsed = buildMaxByPropertyPayload(draft.maxByPropertyText, draft.propertyScope, draft.propertyIds);
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }
    if (JSON.stringify(parsed.value) === JSON.stringify(item.maxByPropertyId ?? {})) {
      setValidationError("");
      return;
    }
    const previous = item.maxByPropertyId ?? null;
    savePatch(
      "max",
      "per-villa maximum",
      { maxScope: "per_property", maxByPropertyId: parsed.value },
      { maxScope: item.maxScope, maxByPropertyId: previous },
    );
  }

  function handlePropertyScopeChange(nextScope: StayAddOnPropertyScope) {
    const prevScope = item.propertyScope;
    const prevIds = item.propertyIds;
    if (nextScope === "all") {
      setDraft((curr) => ({ ...curr, propertyScope: "all", propertyIds: [] }));
      savePatch(
        "villas",
        "villas",
        { propertyScope: "all", propertyIds: [] },
        { propertyScope: prevScope, propertyIds: prevIds },
      );
      return;
    }

    const defaultIds = draft.propertyIds.length > 0 ? draft.propertyIds : properties.slice(0, 1).map((p) => p._id);
    if (defaultIds.length === 0) {
      setValidationError("No active villas are available to select.");
      return;
    }
    // If maxScope is per_property, keep only limits for selected villas so validation stays consistent.
    const nextMaxByProp =
      item.maxScope === "per_property" && item.maxByPropertyId
        ? Object.fromEntries(
            defaultIds.map((id) => [id, item.maxByPropertyId?.[id] ?? 1]),
          ) as Record<Id<"properties">, number>
        : undefined;
    setDraft((curr) => ({ ...curr, propertyScope: "selected", propertyIds: defaultIds }));
    savePatch(
      "villas",
      "villas",
      {
        propertyScope: "selected",
        propertyIds: defaultIds,
        ...(nextMaxByProp ? { maxByPropertyId: nextMaxByProp } : {}),
      },
      {
        propertyScope: prevScope,
        propertyIds: prevIds,
        ...(nextMaxByProp ? { maxByPropertyId: item.maxByPropertyId ?? null } : {}),
      },
    );
  }

  function handleToggleProperty(propertyId: Id<"properties">, checked: boolean) {
    const nextIds = checked
      ? [...new Set([...draft.propertyIds, propertyId])]
      : draft.propertyIds.filter((id) => id !== propertyId);
    if (nextIds.length === 0) {
      setValidationError("Select at least one villa, or switch to All villas.");
      return;
    }
    const prevIds = item.propertyIds;
    const nextMaxByProp =
      item.maxScope === "per_property"
        ? (Object.fromEntries(
            nextIds.map((id) => [id, item.maxByPropertyId?.[id] ?? 1]),
          ) as Record<Id<"properties">, number>)
        : undefined;
    setDraft((curr) => ({ ...curr, propertyIds: nextIds }));
    savePatch(
      "villas",
      "villas",
      {
        propertyScope: "selected",
        propertyIds: nextIds,
        ...(nextMaxByProp ? { maxByPropertyId: nextMaxByProp } : {}),
      },
      {
        propertyScope: item.propertyScope,
        propertyIds: prevIds,
        ...(nextMaxByProp ? { maxByPropertyId: item.maxByPropertyId ?? null } : {}),
      },
    );
  }

  function handleRequiresConfirmationChange(checked: boolean) {
    if (checked === item.requiresConfirmation) return;
    const previous = item.requiresConfirmation;
    setDraft((curr) => ({ ...curr, requiresConfirmation: checked }));
    savePatch(
      "requiresConfirmation",
      "staff confirmation",
      { requiresConfirmation: checked },
      { requiresConfirmation: previous },
      () => setDraft((curr) => ({ ...curr, requiresConfirmation: previous })),
    );
  }

  function handleQuestionChange(key: string, pref: IntakePreference) {
    const prevPrefs = item.questionPreferences;
    const nextPrefs: IntakePreferences = { ...draft.questionPreferences, [key]: pref };
    setDraft((curr) => ({ ...curr, questionPreferences: nextPrefs }));
    savePatch(
      `question:${key}`,
      "guest questions",
      { questionPreferences: nextPrefs },
      { questionPreferences: prevPrefs },
      () => setDraft((curr) => ({ ...curr, questionPreferences: prevPrefs })),
    );
  }

  async function handleArchiveConfirm() {
    setArchiveBusy(true);
    setValidationError("");
    try {
      await archiveStayAddOn({ stayAddOnId: item._id });
      setArchiveConfirmOpen(false);
    } catch (err) {
      setValidationError(errorText(err, "Could not archive this stay add-on."));
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleRestore() {
    setArchiveBusy(true);
    setValidationError("");
    try {
      await restoreStayAddOn({ stayAddOnId: item._id });
    } catch (err) {
      setValidationError(errorText(err, "Could not restore this stay add-on."));
    } finally {
      setArchiveBusy(false);
    }
  }

  return (
    <Card className="min-w-0 overflow-hidden p-0">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-foreground">{item.name}</h3>
          <p className="text-xs text-muted-foreground">
            {isArchived
              ? `Archived${item.archivedAt ? ` ${staffDate(item.archivedAt)}` : ""}. Restore to put back on sale.`
              : "Changes save as you go."}
          </p>
        </div>
        {!isArchived ? <SaveStatus {...saveStatus.props} /> : null}
      </div>

      <div className="min-w-0 p-4 sm:p-5">
        <StayAddOnFieldsForm
          draft={draft}
          properties={properties}
          isNew={false}
          disabled={isArchived}
          fieldPrefix={fieldPrefix}
          validationError={validationError}
          onNameChange={(name) => setDraft((curr) => ({ ...curr, name }))}
          onNameCommit={commitName}
          onDescriptionChange={(description) => setDraft((curr) => ({ ...curr, description }))}
          onDescriptionCommit={commitDescription}
          onPriceChange={(priceText) => setDraft((curr) => ({ ...curr, priceText }))}
          onPriceCommit={commitPrice}
          onChargeUnitChange={handleChargeUnitChange}
          onVatChange={handleVatChange}
          onNoticeChange={handleNoticeChange}
          onMaxScopeChange={handleMaxScopeChange}
          onMaxPerStayChange={(maxPerStayText) => setDraft((curr) => ({ ...curr, maxPerStayText }))}
          onMaxPerStayCommit={commitMaxPerStay}
          onMaxByPropertyChange={(propertyId, value) =>
            setDraft((curr) => ({
              ...curr,
              maxByPropertyText: { ...curr.maxByPropertyText, [propertyId]: value },
            }))
          }
          onMaxByPropertyCommit={commitMaxByProperty}
          onPropertyScopeChange={handlePropertyScopeChange}
          onToggleProperty={handleToggleProperty}
          onRequiresConfirmationChange={handleRequiresConfirmationChange}
          onQuestionChange={handleQuestionChange}
          photoControl={
            <div className="grid gap-1">
              <PhotoPickerButton
                label
                shape="rounded-lg"
                photoUrl={item.imageUrl}
                name={item.name}
                unnamed="stay add-on"
                thumb={<AddOnThumb imageUrl={item.imageUrl} name={item.name} className="size-12" />}
                title={`${item.name} photo`}
                description="Shown to guests in My trip and after booking."
                disabled={isArchived}
                onPhoto={async (photo) => {
                  await saveStatus.run(
                    async () => {
                      await uploadAndSave(photo, (storageId) =>
                        updateStayAddOn({ stayAddOnId: item._id, imageStorageId: storageId }),
                      );
                    },
                    { key: "photo", what: "photo" },
                  );
                }}
                onRemove={async () => {
                  await saveStatus.run(
                    async () => {
                      await updateStayAddOn({ stayAddOnId: item._id, imageStorageId: null });
                    },
                    { key: "photo", what: "photo" },
                  );
                }}
                onError={setPhotoError}
              />
              {photoError ? (
                <p role="alert" className="text-xs text-destructive">
                  {photoError}
                </p>
              ) : null}
            </div>
          }
        />

        <div className="mt-6 flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          {isArchived ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={archiveBusy}
              onClick={() => void handleRestore()}
            >
              <RotateCcw aria-hidden className="size-4" />
              {archiveBusy ? "Restoring…" : "Restore"}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={archiveConfirmOpen}
              aria-controls={`${fieldPrefix}-archive-confirm`}
              disabled={archiveBusy}
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setArchiveConfirmOpen((open) => !open)}
            >
              <Archive aria-hidden className="size-4" />
              Archive
            </Button>
          )}
        </div>

        {archiveConfirmOpen && !isArchived ? (
          <div
            id={`${fieldPrefix}-archive-confirm`}
            role="region"
            aria-label="Confirm archive"
            className="mt-3 grid gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5 text-sm"
          >
            <p className="text-foreground">
              <strong>Archive {item.name}?</strong> Guests can&apos;t add it any more, in My trip, after booking or at the desk. Any stays that already have it keep it.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={archiveBusy}
                onClick={() => setArchiveConfirmOpen(false)}
              >
                Keep it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={archiveBusy}
                onClick={() => void handleArchiveConfirm()}
              >
                {archiveBusy ? "Archiving…" : "Archive"}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="mt-5">
          <HistoryDisclosure label="History">
            <StayAddOnHistoryPanel
              stayAddOnId={item._id}
              title={`${item.name} history`}
              propertyNames={propertyNames}
            />
          </HistoryDisclosure>
        </div>
      </div>
    </Card>
  );
}

function NewStayAddOnPanel({
  properties,
  onCreated,
  onCancel,
}: {
  properties: CatalogueProperty[];
  onCreated: (id: Id<"stayAddOns">) => void;
  onCancel: () => void;
}) {
  const createStayAddOn = useMutation(api.bookings.stayAddOns.createStayAddOn);
  const photo = usePhotoDraft();
  const fieldPrefix = useId();
  const [draft, setDraft] = useState<AddOnFormDraft>(() => emptyDraft(properties));
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const name = draft.name.trim();
    if (!name || name.length > STAY_ADD_ON_NAME_MAX) {
      setError(`Enter a name of 1–${STAY_ADD_ON_NAME_MAX} characters.`);
      return;
    }
    const description = draft.description.trim();
    if (description.length > STAY_ADD_ON_DESCRIPTION_MAX) {
      setError(`Description must be at most ${STAY_ADD_ON_DESCRIPTION_MAX} characters.`);
      return;
    }
    const parsedPrice = parsePriceToSatang(draft.priceText);
    if (!parsedPrice.ok) {
      setError(parsedPrice.error);
      return;
    }
    if (draft.propertyScope === "selected" && draft.propertyIds.length === 0) {
      setError("Choose at least one villa when limiting to selected villas.");
      return;
    }

    let maxPerStay: number | undefined;
    let maxByPropertyId: Record<Id<"properties">, number> | undefined;
    if (draft.maxScope === "per_stay") {
      const parsed = parsePositiveLimit(draft.maxPerStayText, "Maximum per stay");
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      maxPerStay = parsed.value;
    } else if (draft.maxScope === "per_property") {
      const eligible =
        draft.propertyScope === "selected"
          ? properties.filter((p) => draft.propertyIds.includes(p._id))
          : properties;
      const map: Record<Id<"properties">, number> = {};
      for (const prop of eligible) {
        const raw = (draft.maxByPropertyText[prop._id] ?? "").trim();
        if (!raw) continue;
        const parsed = parsePositiveLimit(raw, `Maximum for ${prop.name}`);
        if (!parsed.ok) {
          setError(parsed.error);
          return;
        }
        map[prop._id] = parsed.value;
      }
      if (Object.keys(map).length === 0) {
        setError("Enter a maximum for at least one villa.");
        return;
      }
      maxByPropertyId = map;
    }

    setSaving(true);
    try {
      const createdId = await photo.save((imageStorageId) =>
        createStayAddOn({
          name,
          description,
          imageStorageId: imageStorageId ?? undefined,
          price: parsedPrice.value,
          currency: DEFAULT_STAY_ADD_ON_CURRENCY,
          chargeUnit: draft.chargeUnit,
          vatProfile: draft.vatProfile,
          noticeHours: draft.noticeHours,
          maxScope: draft.maxScope,
          maxPerStay,
          maxByPropertyId,
          propertyScope: draft.propertyScope,
          propertyIds: draft.propertyScope === "selected" ? draft.propertyIds : [],
          requiresConfirmation: draft.requiresConfirmation,
          questionPreferences: draft.questionPreferences,
        }),
      );
      onCreated(createdId);
    } catch (err) {
      setError(errorText(err, "Could not create stay add-on."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="min-w-0 overflow-hidden p-0">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-foreground">New stay add-on</h3>
          <p className="text-xs text-muted-foreground">
            Once created, changes save automatically as you edit.
          </p>
        </div>
      </div>
      <form onSubmit={handleSubmit} noValidate className="min-w-0 p-4 sm:p-5">
        <StayAddOnFieldsForm
          draft={draft}
          properties={properties}
          isNew
          disabled={saving || photoBusy}
          fieldPrefix={fieldPrefix}
          validationError={error}
          onNameChange={(name) => setDraft((curr) => ({ ...curr, name }))}
          onDescriptionChange={(description) => setDraft((curr) => ({ ...curr, description }))}
          onPriceChange={(priceText) => setDraft((curr) => ({ ...curr, priceText }))}
          onChargeUnitChange={(chargeUnit) => setDraft((curr) => ({ ...curr, chargeUnit }))}
          onVatChange={(vatProfile) => setDraft((curr) => ({ ...curr, vatProfile }))}
          onNoticeChange={(noticeHours) => setDraft((curr) => ({ ...curr, noticeHours }))}
          onMaxScopeChange={(maxScope) => setDraft((curr) => ({ ...curr, maxScope }))}
          onMaxPerStayChange={(maxPerStayText) => setDraft((curr) => ({ ...curr, maxPerStayText }))}
          onMaxByPropertyChange={(propertyId, value) =>
            setDraft((curr) => ({
              ...curr,
              maxByPropertyText: { ...curr.maxByPropertyText, [propertyId]: value },
            }))
          }
          onPropertyScopeChange={(propertyScope) =>
            setDraft((curr) => ({
              ...curr,
              propertyScope,
              propertyIds:
                propertyScope === "selected" && curr.propertyIds.length === 0
                  ? properties.slice(0, 1).map((p) => p._id)
                  : propertyScope === "all"
                    ? []
                    : curr.propertyIds,
            }))
          }
          onToggleProperty={(propertyId, checked) =>
            setDraft((curr) => ({
              ...curr,
              propertyIds: checked
                ? [...new Set([...curr.propertyIds, propertyId])]
                : curr.propertyIds.filter((id) => id !== propertyId),
            }))
          }
          onRequiresConfirmationChange={(requiresConfirmation) =>
            setDraft((curr) => ({ ...curr, requiresConfirmation }))
          }
          onQuestionChange={(key, pref) =>
            setDraft((curr) => ({
              ...curr,
              questionPreferences: { ...curr.questionPreferences, [key]: pref },
            }))
          }
          photoControl={
            <div className="grid gap-1">
              <PhotoPickerButton
                label
                shape="rounded-lg"
                photoUrl={photo.url}
                name={draft.name}
                unnamed="new stay add-on"
                thumb={<AddOnThumb imageUrl={photo.url} name={draft.name} className="size-12" />}
                title="Stay add-on photo"
                description="Shown to guests in My trip and after booking."
                disabled={saving}
                onPhoto={photo.choose}
                onRemove={photo.remove}
                onError={setPhotoError}
                onBusyChange={setPhotoBusy}
              />
              {photoError ? (
                <p role="alert" className="text-xs text-destructive">
                  {photoError}
                </p>
              ) : null}
            </div>
          }
        />

        <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" size="sm" disabled={saving || photoBusy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving || photoBusy}>
            {saving ? <Spinner className="text-current" label="Creating" /> : null}
            {saving ? "Creating…" : "Create add-on"}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function StayAddOnsCatalogueView() {
  const data = useQuery(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
  const restoreStayAddOn = useMutation(api.bookings.stayAddOns.restoreStayAddOn);

  const [filter, setFilter] = useState<"active" | "archived">("active");
  const [selectedId, setSelectedId] = useState<Id<"stayAddOns"> | null>(null);
  const [creating, setCreating] = useState(false);
  const [restoringId, setRestoringId] = useState<Id<"stayAddOns"> | null>(null);
  const [listError, setListError] = useState("");

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const properties = useMemo(() => data?.properties ?? [], [data?.properties]);
  const propertyNames = useMemo(
    () => new Map(properties.map((property) => [property._id, property.name])),
    [properties],
  );

  const activeItems = useMemo(() => items.filter((item) => item.status === "active"), [items]);
  const archivedItems = useMemo(() => items.filter((item) => item.status === "archived"), [items]);
  const visibleItems = filter === "active" ? activeItems : archivedItems;

  const selectedItem = useMemo(() => {
    if (creating) return null;
    if (selectedId) {
      const exact = visibleItems.find((item) => item._id === selectedId);
      if (exact) return exact;
    }
    return visibleItems[0] ?? null;
  }, [creating, selectedId, visibleItems]);

  async function handleQuickRestore(item: StayAddOn) {
    setRestoringId(item._id);
    setListError("");
    try {
      await restoreStayAddOn({ stayAddOnId: item._id });
      setFilter("active");
      setSelectedId(item._id);
      setCreating(false);
    } catch (err) {
      setListError(errorText(err, "Could not restore this stay add-on."));
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>Hotel</span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">Stay add-ons</span>
      </nav>

      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">Stay add-ons</h2>
          <p className="text-sm text-muted-foreground">
            Guests buy these in My trip and right after booking. The desk sells them in Checkout.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setCreating(true);
            setSelectedId(null);
          }}
        >
          <Plus aria-hidden className="size-4" />
          New add-on
        </Button>
      </div>

      {data === undefined ? (
        <Card className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
          <Spinner label="Loading stay add-ons" />
          <span>Loading stay add-ons…</span>
        </Card>
      ) : items.length === 0 && !creating ? (
        <div className="grid gap-4">
          <Card className="mx-auto flex w-full max-w-lg flex-col items-center gap-3 p-8 text-center">
            <span className="inline-flex size-12 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
              <Gift aria-hidden className="size-5" />
            </span>
            <h3 className="text-base font-semibold text-foreground">No stay add-ons yet</h3>
            <p className="text-sm text-muted-foreground">
              Add breakfast, an extra bed or anything else guests can buy for their stay. Until you add one, guests don&apos;t see a Stay add-ons section.
            </p>
            <Button type="button" size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden className="size-4" />
              New add-on
            </Button>
          </Card>

          <div className="mx-auto flex w-full max-w-lg items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground">
            <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">{D1_PERK_NOTE}</p>
          </div>
        </div>
      ) : (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <Card className="min-w-0 overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-3">
              <div
                role="group"
                aria-label="Filter stay add-ons"
                className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={filter === "active"}
                  onClick={() => {
                    setFilter("active");
                    setCreating(false);
                  }}
                  className={cn(
                    "min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                    filter === "active"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Active {activeItems.length}
                </button>
                <button
                  type="button"
                  aria-pressed={filter === "archived"}
                  onClick={() => {
                    setFilter("archived");
                    setCreating(false);
                  }}
                  className={cn(
                    "min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                    filter === "archived"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Archived {archivedItems.length}
                </button>
              </div>
            </div>

            {listError ? (
              <p role="alert" className="border-b border-border bg-destructive/10 px-3.5 py-2 text-xs text-destructive">
                {listError}
              </p>
            ) : null}

            {visibleItems.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">
                {filter === "active" ? "No active stay add-ons." : "No archived stay add-ons."}
              </p>
            ) : (
              <ul className="divide-y divide-border" aria-label={filter === "active" ? "Active stay add-ons" : "Archived stay add-ons"}>
                {visibleItems.map((item) => {
                  const isSelected = !creating && selectedItem?._id === item._id;
                  const questionCount = activeStayAddOnQuestionCount(item.questionPreferences);
                  const maxLabel = maxBadgeLabel(item, propertyNames);
                  return (
                    <li
                      key={item._id}
                      className={cn(
                        "flex min-w-0 items-start gap-2 transition-colors",
                        isSelected ? "bg-primary/5" : "hover:bg-muted/40",
                      )}
                    >
                      <button
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => {
                          setSelectedId(item._id);
                          setCreating(false);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-start justify-between gap-3 px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          <AddOnThumb
                            imageUrl={item.imageUrl}
                            name={item.name}
                            archived={item.status === "archived"}
                          />
                          <div className="grid min-w-0 gap-1">
                            <span className="break-words text-sm font-semibold text-foreground">
                              {item.name}
                            </span>
                            <span className="break-words text-xs text-muted-foreground">
                              {item.status === "archived" && item.archivedAt
                                ? `Archived ${staffDate(item.archivedAt)}`
                                : `${villasSummary(item, propertyNames)} · ${
                                    item.vatProfile === "exempt" ? "VAT exempt" : "Standard VAT"
                                  } · ${item.noticeHours} h notice`}
                            </span>
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {item.status === "archived" ? (
                                <span className="inline-flex rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                  Archived
                                </span>
                              ) : null}
                              {item.requiresConfirmation ? (
                                <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                                  Needs staff to confirm
                                </span>
                              ) : null}
                              {maxLabel ? (
                                <span className="inline-flex rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                  {maxLabel}
                                </span>
                              ) : null}
                              {questionCount > 0 ? (
                                <span className="inline-flex rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                  {questionCount} {questionCount === 1 ? "question" : "questions"}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          <div className="text-sm font-semibold text-foreground tabular-nums">
                            {formatMoney(item.price, item.currency)}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {STAY_ADD_ON_CHARGE_UNIT_LABELS[item.chargeUnit]}
                          </div>
                        </div>
                      </button>

                      {item.status === "archived" ? (
                        <div className="shrink-0 py-3 pr-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={restoringId === item._id}
                            onClick={() => void handleQuickRestore(item)}
                          >
                            {restoringId === item._id ? "Restoring…" : "Restore"}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex items-start gap-2.5 border-t border-border bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
              <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0">{D1_PERK_NOTE}</p>
            </div>
          </Card>

          <div className="min-w-0">
            {creating ? (
              <NewStayAddOnPanel
                properties={properties}
                onCreated={(id) => {
                  setCreating(false);
                  setFilter("active");
                  setSelectedId(id);
                }}
                onCancel={() => setCreating(false)}
              />
            ) : selectedItem ? (
              <StayAddOnEditorPanel
                key={selectedItem._id}
                item={selectedItem}
                properties={properties}
                propertyNames={propertyNames}
              />
            ) : (
              <Card className="p-6 text-sm text-muted-foreground">
                Select a stay add-on to edit its details, or click New add-on to create one.
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
