import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { IntakePreferences } from "convex/shared/intakeCatalog";
import { MAX_PRICE } from "convex/shared/orderMath";
import {
  DEFAULT_STAY_ADD_ON_CURRENCY,
  DEFAULT_STAY_ADD_ON_NOTICE_HOURS,
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_MAX_LIMIT,
  STAY_ADD_ON_NAME_MAX,
  type StayAddOnChargeUnit,
  type StayAddOnLimit,
  type StayAddOnLimitKind,
  type StayAddOnPropertyScope,
} from "convex/shared/stayAddOns";
import { formatMoney } from "@/shared/format";

type StayAddOnListResult = FunctionReturnType<typeof api.bookings.stayAddOns.listStayAddOns>;
export type StayAddOnView = StayAddOnListResult["items"][number];
export type CatalogueProperty = StayAddOnListResult["properties"][number];
export type VatProfile = StayAddOnView["vatProfile"];

export const D1_PERK_NOTE =
  "Airport pickup and late check-out aren't add-ons. Direct stays get them free: pickup from Samui airport for 3+ nights, and late check-out until 14:00. Paid rides are the Airport Transfer service in Staff bookings › Services.";

export type AddOnFormDraft = {
  name: string;
  description: string;
  priceText: string;
  chargeUnit: StayAddOnChargeUnit;
  vatProfile: VatProfile;
  noticeHours: number;
  limitKind: StayAddOnLimitKind;
  maxPerStayText: string;
  maxByPropertyText: Record<string, string>;
  propertyScope: StayAddOnPropertyScope;
  propertyIds: Id<"properties">[];
  requiresConfirmation: boolean;
  questionPreferences: IntakePreferences;
};

export type DraftFieldKey = keyof AddOnFormDraft;

export type FormFieldErrorKey =
  | "name"
  | "description"
  | "price"
  | "maxPerStay"
  | "maxByProperty"
  | "propertyIds";

export type FormFieldErrors = Partial<Record<FormFieldErrorKey, string>>;

export type CommitField = "name" | "description" | "price" | "maxPerStay" | "maxByProperty";

export type StayAddOnUpdatePatch = {
  name?: string;
  description?: string;
  imageStorageId?: Id<"_storage"> | null;
  price?: number;
  chargeUnit?: StayAddOnChargeUnit;
  vatProfile?: VatProfile;
  noticeHours?: number;
  limit?: StayAddOnLimit;
  propertyScope?: StayAddOnPropertyScope;
  propertyIds?: Id<"properties">[];
  requiresConfirmation?: boolean;
  questionPreferences?: IntakePreferences;
};

export function satangToInputText(satang: number): string {
  const baht = satang / 100;
  return Number.isInteger(baht) ? String(baht) : baht.toFixed(2);
}

export function parsePriceToSatang(raw: string): { ok: true; value: number } | { ok: false; error: string } {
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

export function parsePositiveLimit(
  raw: string,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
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

export function formatPropertyLabel(property: Pick<CatalogueProperty, "name" | "archived">): string {
  return property.archived ? `${property.name} (archived)` : property.name;
}

export function buildPropertyNameMap(properties: readonly CatalogueProperty[]): Map<string, string> {
  return new Map(properties.map((property) => [property._id, formatPropertyLabel(property)]));
}

export function selectableProperties(
  properties: readonly CatalogueProperty[],
  currentSelectedIds: readonly Id<"properties">[],
): CatalogueProperty[] {
  const selectedSet = new Set(currentSelectedIds);
  return properties.filter((property) => !property.archived || selectedSet.has(property._id));
}

export function eligiblePropertiesForLimit(
  properties: readonly CatalogueProperty[],
  propertyScope: StayAddOnPropertyScope,
  selectedPropertyIds: readonly Id<"properties">[],
  existingLimitPropertyIds?: ReadonlySet<string>,
): CatalogueProperty[] {
  if (propertyScope === "selected") {
    const selectedSet = new Set(selectedPropertyIds);
    return properties.filter((property) => selectedSet.has(property._id));
  }
  return properties.filter(
    (property) => !property.archived || Boolean(existingLimitPropertyIds?.has(property._id)),
  );
}

export function buildMaxByPropertyPayload(
  textMap: Record<string, string>,
  eligibleProperties: readonly CatalogueProperty[],
): { ok: true; value: Record<Id<"properties">, number> } | { ok: false; error: string } {
  const result: Record<Id<"properties">, number> = {};
  for (const prop of eligibleProperties) {
    const raw = (textMap[prop._id] ?? "").trim();
    if (!raw) continue;
    const parsed = parsePositiveLimit(raw, `Maximum for ${formatPropertyLabel(prop)}`);
    if (!parsed.ok) return parsed;
    result[prop._id] = parsed.value;
  }
  if (Object.keys(result).length === 0) {
    return { ok: false, error: "Enter a maximum for at least one villa." };
  }
  return { ok: true, value: result };
}

export function draftFromItem(item: StayAddOnView, properties: readonly CatalogueProperty[]): AddOnFormDraft {
  const existingMap = item.limit.kind === "per_property" ? item.limit.byPropertyId : undefined;
  const maxByPropertyText: Record<string, string> = {};
  for (const prop of properties) {
    const val = existingMap?.[prop._id];
    maxByPropertyText[prop._id] = val !== undefined ? String(val) : "";
  }
  if (existingMap) {
    for (const [id, val] of Object.entries(existingMap)) {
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
    limitKind: item.limit.kind,
    maxPerStayText: item.limit.kind === "per_stay" ? String(item.limit.max) : "1",
    maxByPropertyText,
    propertyScope: item.propertyScope,
    propertyIds: [...item.propertyIds],
    requiresConfirmation: item.requiresConfirmation,
    questionPreferences: { ...item.questionPreferences },
  };
}

export function emptyDraft(properties: readonly CatalogueProperty[]): AddOnFormDraft {
  return {
    name: "",
    description: "",
    priceText: "",
    chargeUnit: "per_stay",
    vatProfile: "standard",
    noticeHours: DEFAULT_STAY_ADD_ON_NOTICE_HOURS,
    limitKind: "none",
    maxPerStayText: "1",
    maxByPropertyText: Object.fromEntries(properties.filter((p) => !p.archived).map((p) => [p._id, ""])),
    propertyScope: "all",
    propertyIds: [],
    requiresConfirmation: false,
    questionPreferences: {},
  };
}

/**
 * Re-seeds only non-dirty fields when the server document updates for the same item ID,
 * preserving unsaved typing in any field currently marked dirty.
 */
export function syncDraftWithServerItem(
  currentDraft: AddOnFormDraft,
  serverItem: StayAddOnView,
  properties: readonly CatalogueProperty[],
  dirtyFields: ReadonlySet<DraftFieldKey>,
): AddOnFormDraft {
  const fresh = draftFromItem(serverItem, properties);
  return {
    name: dirtyFields.has("name") ? currentDraft.name : fresh.name,
    description: dirtyFields.has("description") ? currentDraft.description : fresh.description,
    priceText: dirtyFields.has("priceText") ? currentDraft.priceText : fresh.priceText,
    chargeUnit: dirtyFields.has("chargeUnit") ? currentDraft.chargeUnit : fresh.chargeUnit,
    vatProfile: dirtyFields.has("vatProfile") ? currentDraft.vatProfile : fresh.vatProfile,
    noticeHours: dirtyFields.has("noticeHours") ? currentDraft.noticeHours : fresh.noticeHours,
    limitKind: dirtyFields.has("limitKind") ? currentDraft.limitKind : fresh.limitKind,
    maxPerStayText: dirtyFields.has("maxPerStayText") ? currentDraft.maxPerStayText : fresh.maxPerStayText,
    maxByPropertyText: dirtyFields.has("maxByPropertyText")
      ? currentDraft.maxByPropertyText
      : fresh.maxByPropertyText,
    propertyScope: dirtyFields.has("propertyScope") ? currentDraft.propertyScope : fresh.propertyScope,
    propertyIds: dirtyFields.has("propertyIds") ? currentDraft.propertyIds : fresh.propertyIds,
    requiresConfirmation: dirtyFields.has("requiresConfirmation")
      ? currentDraft.requiresConfirmation
      : fresh.requiresConfirmation,
    questionPreferences: dirtyFields.has("questionPreferences")
      ? currentDraft.questionPreferences
      : fresh.questionPreferences,
  };
}

export function validateNewDraft(
  draft: AddOnFormDraft,
  properties: readonly CatalogueProperty[],
):
  | {
      ok: true;
      payload: {
        name: string;
        description: string;
        price: number;
        chargeUnit: StayAddOnChargeUnit;
        vatProfile: VatProfile;
        noticeHours: number;
        limit: StayAddOnLimit;
        propertyScope: StayAddOnPropertyScope;
        propertyIds: Id<"properties">[];
        requiresConfirmation: boolean;
        questionPreferences: IntakePreferences;
      };
    }
  | { ok: false; fieldErrors: FormFieldErrors } {
  const fieldErrors: FormFieldErrors = {};

  const name = draft.name.trim();
  if (!name || name.length > STAY_ADD_ON_NAME_MAX) {
    fieldErrors.name = `Enter a name of 1–${STAY_ADD_ON_NAME_MAX} characters.`;
  }

  const description = draft.description.trim();
  if (description.length > STAY_ADD_ON_DESCRIPTION_MAX) {
    fieldErrors.description = `Description must be at most ${STAY_ADD_ON_DESCRIPTION_MAX} characters.`;
  }

  const parsedPrice = parsePriceToSatang(draft.priceText);
  if (!parsedPrice.ok) {
    fieldErrors.price = parsedPrice.error;
  }

  if (draft.propertyScope === "selected" && draft.propertyIds.length === 0) {
    fieldErrors.propertyIds = "Choose at least one villa when limiting to selected villas.";
  }

  let limit: StayAddOnLimit = { kind: "none" };
  if (draft.limitKind === "per_stay") {
    const parsed = parsePositiveLimit(draft.maxPerStayText, "Maximum per stay");
    if (!parsed.ok) {
      fieldErrors.maxPerStay = parsed.error;
    } else {
      limit = { kind: "per_stay", max: parsed.value };
    }
  } else if (draft.limitKind === "per_property") {
    const eligible = eligiblePropertiesForLimit(properties, draft.propertyScope, draft.propertyIds);
    const parsed = buildMaxByPropertyPayload(draft.maxByPropertyText, eligible);
    if (!parsed.ok) {
      fieldErrors.maxByProperty = parsed.error;
    } else {
      limit = { kind: "per_property", byPropertyId: parsed.value };
    }
  }

  if (Object.keys(fieldErrors).length > 0 || !parsedPrice.ok) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    payload: {
      name,
      description,
      price: parsedPrice.value,
      chargeUnit: draft.chargeUnit,
      vatProfile: draft.vatProfile,
      noticeHours: draft.noticeHours,
      limit,
      propertyScope: draft.propertyScope,
      propertyIds: draft.propertyScope === "selected" ? draft.propertyIds : [],
      requiresConfirmation: draft.requiresConfirmation,
      questionPreferences: draft.questionPreferences,
    },
  };
}

export function villasSummary(item: StayAddOnView, propertyNames: ReadonlyMap<string, string>): string {
  if (item.propertyScope === "all") return "All villas";
  const names = item.propertyIds.map((id) => propertyNames.get(id) ?? "Villa");
  if (names.length === 0) return "Selected villas";
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

export function maxBadgeLabel(
  item: StayAddOnView,
  propertyNames: ReadonlyMap<string, string>,
): string | null {
  if (item.limit.kind === "per_stay") {
    return `Max ${item.limit.max}`;
  }
  if (item.limit.kind === "per_property") {
    const entries = Object.entries(item.limit.byPropertyId);
    if (entries.length === 1) {
      const [id, limit] = entries[0];
      return `Max ${limit} in ${propertyNames.get(id) ?? "villa"}`;
    }
    if (entries.length > 1) return "Per-villa max";
  }
  return null;
}

export function focusHeadingIfCompactViewport(heading: HTMLElement | null) {
  if (!heading || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  if (!window.matchMedia("(max-width: 1023px)").matches) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  heading.scrollIntoView?.({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
  heading.focus({ preventScroll: true });
}
