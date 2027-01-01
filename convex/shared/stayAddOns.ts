import { v, type Infer } from 'convex/values';
import type { IntakePreferences } from './intakeCatalog';

export const stayAddOnChargeUnitValidator = v.union(
  v.literal('per_stay'),
  v.literal('per_night'),
  v.literal('per_evening'),
  v.literal('per_guest_per_morning'),
  v.literal('per_item'),
);
export type StayAddOnChargeUnit = Infer<typeof stayAddOnChargeUnitValidator>;

export const STAY_ADD_ON_CHARGE_UNIT_LABELS: Record<StayAddOnChargeUnit, string> = {
  per_stay: 'per stay',
  per_night: 'per night',
  per_evening: 'per evening',
  per_guest_per_morning: 'per guest per morning',
  per_item: 'per item',
};

export const STAY_ADD_ON_CHARGE_UNIT_OPTIONS: readonly { value: StayAddOnChargeUnit; label: string }[] = [
  { value: 'per_stay', label: 'Per stay' },
  { value: 'per_night', label: 'Per night' },
  { value: 'per_evening', label: 'Per evening' },
  { value: 'per_guest_per_morning', label: 'Per guest per morning' },
  { value: 'per_item', label: 'Per item' },
];

export const STAY_ADD_ON_NOTICE_HOURS = [12, 24, 48, 72] as const;
export type StayAddOnNoticeHours = (typeof STAY_ADD_ON_NOTICE_HOURS)[number];

export const stayAddOnLimitValidator = v.union(
  v.object({ kind: v.literal('none') }),
  v.object({ kind: v.literal('per_stay'), max: v.number() }),
  v.object({ kind: v.literal('per_property'), byPropertyId: v.record(v.id('properties'), v.number()) }),
);
export type StayAddOnLimit = Infer<typeof stayAddOnLimitValidator>;
export type StayAddOnLimitKind = StayAddOnLimit['kind'];

export const stayAddOnPropertyScopeValidator = v.union(
  v.literal('all'),
  v.literal('selected'),
);
export type StayAddOnPropertyScope = Infer<typeof stayAddOnPropertyScopeValidator>;

export const stayAddOnStatusValidator = v.union(
  v.literal('active'),
  v.literal('archived'),
);

export const STAY_ADD_ON_NAME_MAX = 120;
export const STAY_ADD_ON_DESCRIPTION_MAX = 500;
export const STAY_ADD_ON_MAX_LIMIT = 99;
export const DEFAULT_STAY_ADD_ON_NOTICE_HOURS: StayAddOnNoticeHours = 24;
export const DEFAULT_STAY_ADD_ON_CURRENCY = 'THB';

/** D6: Per-guest pricing counts every guest, children included. */
export function isPerGuestChargeUnit(unit: StayAddOnChargeUnit): boolean {
  return unit === 'per_guest_per_morning';
}

/**
 * How many a whole stay needs, and how that was counted ("4 guests × 3 mornings"); one of anything else. A stay has
 * as many mornings and evenings as nights.
 */
export function stayAddOnQuantity(unit: StayAddOnChargeUnit, stay: { guests: number; nights: number } | null): { qty: number; count: string | null } {
  const nights = Math.max(0, stay?.nights ?? 0), guests = Math.max(1, stay?.guests ?? 1);
  if (!nights) return { qty: 1, count: null };
  const of = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  if (unit === 'per_guest_per_morning') return { qty: guests * nights, count: `${of(guests, 'guest')} × ${of(nights, 'morning')}` };
  if (unit === 'per_night') return { qty: nights, count: of(nights, 'night') };
  if (unit === 'per_evening') return { qty: nights, count: of(nights, 'evening') };
  return { qty: 1, count: null };
}

/** Whether this add-on is a ride, by its name: then it is asked for a day, a time and a flight. */
export const isRideAddOn = (name: string) => /pick[\s-]?up|drop[\s-]?off|transfer|airport|shuttle|taxi|รับส่ง|สนามบิน/i.test(name);

export function isValidStayAddOnNoticeHours(hours: number): hours is StayAddOnNoticeHours {
  return (STAY_ADD_ON_NOTICE_HOURS as readonly number[]).includes(hours);
}

export function activeStayAddOnQuestionCount(preferences: IntakePreferences): number {
  return Object.values(preferences).filter((value) => value === 'optional' || value === 'required').length;
}

/**
 * Maximum quantity of a stay add-on allowed on one stay (or for a specific villa).
 * Returns `null` when unlimited, or `0` when the add-on is not offered for that villa.
 */
export function stayAddOnMaxForProperty(
  addOn: {
    limit: StayAddOnLimit;
    propertyScope: StayAddOnPropertyScope;
    propertyIds: readonly string[];
  },
  propertyId?: string,
): number | null {
  if (propertyId && addOn.propertyScope === 'selected' && !addOn.propertyIds.includes(propertyId)) {
    return 0;
  }
  if (addOn.limit.kind === 'none') return null;
  if (addOn.limit.kind === 'per_stay') return addOn.limit.max;
  if (!propertyId) return null;
  const max = (addOn.limit.byPropertyId as Record<string, number | undefined>)[propertyId];
  return max ?? null;
}

export type StayAddOnOrderLine = {
  kind: string;
  stayAddOnId?: string;
  qty: number;
};

/** Sums quantities per `stayAddOnId` across all `stay_addon` rows on an order. */
export function sumStayAddOnQuantities(lines: readonly StayAddOnOrderLine[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const line of lines) {
    if (line.kind !== 'stay_addon' || !line.stayAddOnId) continue;
    totals.set(line.stayAddOnId, (totals.get(line.stayAddOnId) ?? 0) + line.qty);
  }
  return totals;
}

/** Total quantity of one stay add-on currently on an order. */
export function stayAddOnQtyOnOrder(lines: readonly StayAddOnOrderLine[], stayAddOnId: string): number {
  return sumStayAddOnQuantities(lines).get(stayAddOnId) ?? 0;
}

const SAFE_CHARGE_UNIT_LABELS = new Set<string>(Object.values(STAY_ADD_ON_CHARGE_UNIT_LABELS));

/**
 * Returns only the safe catalogue charge-unit label for receipts, stripping any free-text desk note
 * so flight numbers or ad-hoc notes never appear on printed or shared tax receipts.
 */
export function safeStayAddOnReceiptDetail(detail: string | undefined): string {
  if (!detail) return '';
  const head = detail.split(' · ')[0]?.trim() ?? '';
  return SAFE_CHARGE_UNIT_LABELS.has(head) ? head : '';
}
