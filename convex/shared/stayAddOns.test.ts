import { describe, expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import {
  activeStayAddOnQuestionCount,
  isPerGuestChargeUnit,
  isValidStayAddOnNoticeHours,
  safeStayAddOnReceiptDetail,
  stayAddOnMaxForProperty,
  stayAddOnQtyOnOrder,
  sumStayAddOnQuantities,
} from './stayAddOns';

const VILLA_A = 'prop_a' as Id<'properties'>;
const VILLA_B = 'prop_b' as Id<'properties'>;
const VILLA_C = 'prop_c' as Id<'properties'>;

describe('stayAddOnMaxForProperty', () => {
  it('returns null (unlimited) for limit.kind === none when offered, and 0 when excluded by selected scope', () => {
    const allUnlimited = { limit: { kind: 'none' as const }, propertyScope: 'all' as const, propertyIds: [] };
    expect(stayAddOnMaxForProperty(allUnlimited)).toBeNull();
    expect(stayAddOnMaxForProperty(allUnlimited, VILLA_A)).toBeNull();

    const selectedUnlimited = {
      limit: { kind: 'none' as const },
      propertyScope: 'selected' as const,
      propertyIds: [VILLA_A],
    };
    expect(stayAddOnMaxForProperty(selectedUnlimited)).toBeNull();
    expect(stayAddOnMaxForProperty(selectedUnlimited, VILLA_A)).toBeNull();
    expect(stayAddOnMaxForProperty(selectedUnlimited, VILLA_B)).toBe(0);
  });

  it('enforces limit.max for per_stay both with and without a linked propertyId, while blocking excluded villas', () => {
    const allPerStay = { limit: { kind: 'per_stay' as const, max: 2 }, propertyScope: 'all' as const, propertyIds: [] };
    expect(stayAddOnMaxForProperty(allPerStay)).toBe(2);
    expect(stayAddOnMaxForProperty(allPerStay, VILLA_A)).toBe(2);

    const selectedPerStay = {
      limit: { kind: 'per_stay' as const, max: 3 },
      propertyScope: 'selected' as const,
      propertyIds: [VILLA_A],
    };
    expect(stayAddOnMaxForProperty(selectedPerStay)).toBe(3);
    expect(stayAddOnMaxForProperty(selectedPerStay, VILLA_A)).toBe(3);
    expect(stayAddOnMaxForProperty(selectedPerStay, VILLA_B)).toBe(0);
  });

  it('handles per_property limits for all vs selected scopes, with and without propertyId', () => {
    const allPerProperty = {
      limit: { kind: 'per_property' as const, byPropertyId: { [VILLA_A]: 1, [VILLA_B]: 4 } },
      propertyScope: 'all' as const,
      propertyIds: [],
    };
    expect(stayAddOnMaxForProperty(allPerProperty)).toBeNull();
    expect(stayAddOnMaxForProperty(allPerProperty, VILLA_A)).toBe(1);
    expect(stayAddOnMaxForProperty(allPerProperty, VILLA_B)).toBe(4);
    // Property without a specific cap under propertyScope === 'all' is unlimited (null), NOT 0 (not offered).
    expect(stayAddOnMaxForProperty(allPerProperty, VILLA_C)).toBeNull();

    const selectedPerProperty = {
      limit: { kind: 'per_property' as const, byPropertyId: { [VILLA_A]: 2 } },
      propertyScope: 'selected' as const,
      propertyIds: [VILLA_A, VILLA_B],
    };
    expect(stayAddOnMaxForProperty(selectedPerProperty)).toBeNull();
    expect(stayAddOnMaxForProperty(selectedPerProperty, VILLA_A)).toBe(2);
    // Included in selected villas with no specific cap -> unlimited (null).
    expect(stayAddOnMaxForProperty(selectedPerProperty, VILLA_B)).toBeNull();
    // Excluded from selected villas -> 0 (not offered).
    expect(stayAddOnMaxForProperty(selectedPerProperty, VILLA_C)).toBe(0);
  });
});

describe('stay add-on quantity summing and receipt detail helpers', () => {
  it('sums quantities per stayAddOnId and ignores non-stay_addon rows', () => {
    const lines = [
      { kind: 'service', qty: 2 },
      { kind: 'stay_addon', stayAddOnId: 'a1', qty: 1 },
      { kind: 'stay_addon', stayAddOnId: 'a2', qty: 3 },
      { kind: 'stay_addon', stayAddOnId: 'a1', qty: 2 },
      { kind: 'stay_addon', qty: 5 },
    ];
    expect(sumStayAddOnQuantities(lines)).toEqual(new Map([['a1', 3], ['a2', 3]]));
    expect(stayAddOnQtyOnOrder(lines, 'a1')).toBe(3);
    expect(stayAddOnQtyOnOrder(lines, 'a2')).toBe(3);
    expect(stayAddOnQtyOnOrder(lines, 'missing')).toBe(0);
  });

  it('strips free-text desk notes from receipt detail while keeping safe charge unit labels', () => {
    expect(safeStayAddOnReceiptDetail('per stay')).toBe('per stay');
    expect(safeStayAddOnReceiptDetail('per evening · Flight TG123 arriving 14:30')).toBe('per evening');
    expect(safeStayAddOnReceiptDetail('per guest per morning · 4 guests')).toBe('per guest per morning');
    expect(safeStayAddOnReceiptDetail('per night')).toBe('per night');
    expect(safeStayAddOnReceiptDetail('per item')).toBe('per item');
    expect(safeStayAddOnReceiptDetail('Flight TG123')).toBe('');
    expect(safeStayAddOnReceiptDetail(undefined)).toBe('');
  });

  it('checks per-guest units, notice hours, and intake question counts', () => {
    expect(isPerGuestChargeUnit('per_guest_per_morning')).toBe(true);
    expect(isPerGuestChargeUnit('per_stay')).toBe(false);
    expect(isValidStayAddOnNoticeHours(24)).toBe(true);
    expect(isValidStayAddOnNoticeHours(36)).toBe(false);
    expect(activeStayAddOnQuestionCount({ allergies: 'optional', dietary: 'required', arrival: 'off' })).toBe(2);
  });
});
