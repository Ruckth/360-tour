import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { weekRange } from '@/components/admin/roster-format';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-30T05:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

it('names the month and year once', () => {
  expect(weekRange('2026-12-07', '2026-12-13')).toBe('7 – 13 Dec');
  expect(weekRange('2027-03-08', '2027-03-14')).toBe('8 – 14 Mar 2027');
  expect(weekRange('2027-03-29', '2027-04-04')).toBe('29 Mar – 4 Apr 2027');
  expect(weekRange('2026-12-28', '2027-01-03')).toBe('28 Dec 2026 – 3 Jan 2027');
});
