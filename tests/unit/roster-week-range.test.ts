import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { weekRange } from '@/components/admin/roster-format';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T10:00:00+07:00'));
});
afterEach(() => vi.useRealTimers());

it('names a week compactly: the start drops the month and year it shares with the end', () => {
  expect(weekRange('2026-12-07', '2026-12-13')).toBe('7 – 13 Dec');
  expect(weekRange('2026-11-30', '2026-12-06')).toBe('30 Nov – 6 Dec');
  expect(weekRange('2027-03-08', '2027-03-14')).toBe('8 – 14 Mar 2027');
  expect(weekRange('2027-03-29', '2027-04-04')).toBe('29 Mar – 4 Apr 2027');
  expect(weekRange('2027-12-27', '2028-01-02')).toBe('27 Dec 2027 – 2 Jan 2028');
  // This year into next: the start keeps its own (implied) year.
  expect(weekRange('2026-12-28', '2027-01-03')).toBe('28 Dec – 3 Jan 2027');
});
