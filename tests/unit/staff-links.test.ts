// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseStaffCalendarLink, parseStaffRosterLink, staffCalendarHref, staffRosterHref } from '@/lib/staff-links';
import { staffFilterLabel } from '@/components/admin/AdminStaffBookingsView';

vi.mock('@/platform/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

it('builds and validates calendar and roster deep links', () => {
  expect(staffCalendarHref({ date: '2026-12-01', staffId: 'staff123abc', appointmentId: 'appt456def' })).toBe('/admin/staff/calendar?date=2026-12-01&staff=staff123abc&appointment=appt456def');
  expect(staffCalendarHref()).toBe('/admin/staff/calendar');
  expect(parseStaffCalendarLink(new URLSearchParams('date=2026-02-30&staff=a%20b&appointment=appt456def'))).toEqual({ date: undefined, staffId: undefined, appointmentId: 'appt456def' });
  expect(staffRosterHref({ date: '2026-12-04', staffId: 'staff123abc' })).toBe('/admin/staff/roster?date=2026-12-04&staff=staff123abc');
  expect(parseStaffRosterLink(new URLSearchParams('date=2026-12-04&staff=staff123abc'))).toEqual({ date: '2026-12-04', staffId: 'staff123abc' });
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('who needs cover has a link of its own: the list from a day on, or one booking of it', () => {
  expect(staffCalendarHref({ date: '2026-12-01', cover: 'all' })).toBe('/admin/staff/calendar?date=2026-12-01&cover=all');
  const href = staffCalendarHref({ date: '2026-12-01', cover: 'appt456def' });
  expect(parseStaffCalendarLink(new URLSearchParams(href.split('?')[1]))).toMatchObject({ date: '2026-12-01', cover: 'appt456def' });
  // Without its day, or with something that is no id, the calendar opens as it is.
  expect(parseStaffCalendarLink(new URLSearchParams('cover=all'))).not.toHaveProperty('cover');
  expect(parseStaffCalendarLink(new URLSearchParams('date=2026-12-01&cover=a%20b'))).not.toHaveProperty('cover');
});

it('D22: the staff filter trigger reports appointments of hidden staff', () => {
  expect(staffFilterLabel(4, 5, 3)).toBe('4 of 5 staff · 3 hidden appts');
  expect(staffFilterLabel(4, 5, 1)).toBe('4 of 5 staff · 1 hidden appt');
  expect(staffFilterLabel(5, 5, 0)).toBe('5 of 5 staff');
});

it('a free time on the roster opens the calendar with a new booking there', () => {
  const href = staffCalendarHref({ date: '2026-12-01', staffId: 'staff123abc', bookAt: '10:15' });
  expect(href).toBe('/admin/staff/calendar?date=2026-12-01&staff=staff123abc&at=10%3A15&new=1');
  expect(parseStaffCalendarLink(new URLSearchParams(href.split('?')[1]))).toMatchObject({ date: '2026-12-01', staffId: 'staff123abc', bookAt: '10:15' });
  // A time without its day, or no time of day at all, opens the calendar as it is.
  expect(parseStaffCalendarLink(new URLSearchParams('at=10:15'))).not.toHaveProperty('bookAt');
  expect(parseStaffCalendarLink(new URLSearchParams('date=2026-12-01&at=25:00'))).not.toHaveProperty('bookAt');
  expect(staffCalendarHref({ bookAt: '10:15' })).toBe('/admin/staff/calendar');
});

it('a time a guest agreed to in a chat opens the calendar with their massage in the hand', () => {
  const asked = { serviceId: 'thai123abc', minutes: 90, people: 2, chat: 'chat456def' }, href = staffCalendarHref({ date: '2026-12-01', bookAt: '10:15', asked });
  expect(href).toBe('/admin/staff/calendar?date=2026-12-01&at=10%3A15&new=1&service=thai123abc&minutes=90&people=2&chat=chat456def');
  const read = (search: string) => parseStaffCalendarLink(new URLSearchParams(search));
  expect(read(href.split('?')[1])).toMatchObject({ date: '2026-12-01', bookAt: '10:15', asked });
  // Without a time it agrees to nothing, and half of it is nothing either: the bar opens as usual.
  expect(staffCalendarHref({ date: '2026-12-01', asked })).toBe('/admin/staff/calendar?date=2026-12-01');
  for (const broken of ['service=thai123abc&minutes=90&people=2', 'service=a%20b&minutes=90&people=2&chat=chat456def', 'service=thai123abc&minutes=0&people=2&chat=chat456def', 'service=thai123abc&minutes=90&people=1.5&chat=chat456def', 'service=thai123abc&people=2&chat=chat456def']) expect(read(`date=2026-12-01&at=10:15&${broken}`)).not.toHaveProperty('asked');
  expect(read('service=thai123abc&minutes=90&people=2&chat=chat456def')).not.toHaveProperty('asked');
});

it('a customer’s page opens the calendar with a new booking for them', () => {
  expect(staffCalendarHref({ customerId: 'cust123abc' })).toBe('/admin/staff/calendar?new=1&customer=cust123abc');
  expect(parseStaffCalendarLink(new URLSearchParams('new=1&customer=cust123abc'))).toMatchObject({ customerId: 'cust123abc' });
  expect(parseStaffCalendarLink(new URLSearchParams('new=1&customer=a%20b'))).not.toHaveProperty('customerId');
});
