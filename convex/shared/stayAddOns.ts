import { v, type Infer } from 'convex/values';
import type { IntakePreferences } from './intakeCatalog';

export const STAY_ADD_ON_CHARGE_UNITS = [
  'per_stay',
  'per_night',
  'per_evening',
  'per_guest_per_morning',
  'per_item',
] as const;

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

export const stayAddOnMaxScopeValidator = v.union(
  v.literal('none'),
  v.literal('per_stay'),
  v.literal('per_property'),
);
export type StayAddOnMaxScope = Infer<typeof stayAddOnMaxScopeValidator>;

export const stayAddOnPropertyScopeValidator = v.union(
  v.literal('all'),
  v.literal('selected'),
);
export type StayAddOnPropertyScope = Infer<typeof stayAddOnPropertyScopeValidator>;

export const stayAddOnStatusValidator = v.union(
  v.literal('active'),
  v.literal('archived'),
);
export type StayAddOnStatus = Infer<typeof stayAddOnStatusValidator>;

export const STAY_ADD_ON_NAME_MAX = 120;
export const STAY_ADD_ON_DESCRIPTION_MAX = 500;
export const STAY_ADD_ON_MAX_LIMIT = 99;
export const DEFAULT_STAY_ADD_ON_NOTICE_HOURS: StayAddOnNoticeHours = 24;
export const DEFAULT_STAY_ADD_ON_CURRENCY = 'THB';

/** D6: Per-guest pricing counts every guest, children included. */
export function isPerGuestChargeUnit(unit: StayAddOnChargeUnit): boolean {
  return unit === 'per_guest_per_morning';
}

export function isValidStayAddOnNoticeHours(hours: number): hours is StayAddOnNoticeHours {
  return (STAY_ADD_ON_NOTICE_HOURS as readonly number[]).includes(hours);
}

export function activeStayAddOnQuestionCount(preferences: IntakePreferences): number {
  return Object.values(preferences).filter((value) => value === 'optional' || value === 'required').length;
}
