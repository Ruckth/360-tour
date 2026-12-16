import { describe, expect, it } from 'vitest';
import { PAY_DEFAULTS, type PayProgramme } from './programme';
import { groupIdFor, resolveRate } from './rates';

const none = { kind: 'none' } as const;
const programme: PayProgramme = {
  ...structuredClone(PAY_DEFAULTS),
  levels: [
    { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'therapist' },
    { id: 'orphan', name: 'Orphan', metal: 'bronze', salary: 0, groupId: 'none' },
  ],
  groups: [
    {
      id: 'therapist', name: 'Therapist',
      rates: { service: { kind: 'percent', bps: 1000 }, product: { kind: 'percent', bps: 500 }, package: none, session: { kind: 'fixed', amount: 10_000 }, stayAddon: none },
      overrides: [
        { saleType: 'service', scope: 'item', refId: 'ritual', label: 'Signature ritual', rate: { kind: 'fixed', amount: 35_000 } },
        { saleType: 'service', scope: 'category', refId: 'massage', label: 'Massage', rate: { kind: 'percent', bps: 1200 } },
        { saleType: 'product', scope: 'item', refId: 'ritual', label: 'Same id, other sale type', rate: { kind: 'percent', bps: 2000 } },
      ],
    },
    ...structuredClone(PAY_DEFAULTS.groups),
  ],
};

describe('staff pay rates', () => {
  it('resolves the most specific rate: line override, item, category, then the group rate', () => {
    const line = { kind: 'fixed', amount: 50_000 } as const;
    expect(resolveRate(programme, 'therapist', 'service', { itemId: 'ritual', categoryId: 'massage' }, line)).toEqual({ rate: line, scope: 'override' });
    expect(resolveRate(programme, 'therapist', 'service', { itemId: 'ritual', categoryId: 'massage' })).toEqual({ rate: { kind: 'fixed', amount: 35_000 }, scope: 'item' });
    expect(resolveRate(programme, 'therapist', 'service', { itemId: 'facial', categoryId: 'massage' })).toEqual({ rate: { kind: 'percent', bps: 1200 }, scope: 'category' });
    expect(resolveRate(programme, 'therapist', 'service', { itemId: 'facial', categoryId: 'face' })).toEqual({ rate: { kind: 'percent', bps: 1000 }, scope: 'group' });
    expect(resolveRate(programme, 'therapist', 'service', {})).toEqual({ rate: { kind: 'percent', bps: 1000 }, scope: 'group' });
    // Overrides apply to their own sale type only.
    expect(resolveRate(programme, 'therapist', 'session', { itemId: 'ritual' })).toEqual({ rate: { kind: 'fixed', amount: 10_000 }, scope: 'group' });
    expect(resolveRate(programme, 'therapist', 'product', { itemId: 'ritual' })).toEqual({ rate: { kind: 'percent', bps: 2000 }, scope: 'item' });
  });

  it('earns nothing in an unknown group', () => {
    expect(resolveRate(programme, 'gone', 'service', { itemId: 'ritual' })).toEqual({ rate: none, scope: 'group' });
    expect(resolveRate(programme, 'none', 'product', {})).toEqual({ rate: none, scope: 'group' });
  });

  it('puts a level follower in the level’s group, and anyone without a level or with an unknown group in “No commission”', () => {
    expect(groupIdFor(programme, { levelId: 'therapist', group: { follow: 'level' } })).toBe('therapist');
    expect(groupIdFor(programme, { levelId: null, group: { follow: 'level' } })).toBe('none');
    expect(groupIdFor(programme, { levelId: 'gone', group: { follow: 'level' } })).toBe('none');
    expect(groupIdFor(programme, { levelId: 'orphan', group: { follow: 'level' } })).toBe('none');
    expect(groupIdFor(programme, { levelId: null, group: { groupId: 'therapist' } })).toBe('therapist');
    expect(groupIdFor(programme, { levelId: 'therapist', group: { groupId: 'gone' } })).toBe('none');
  });
});
