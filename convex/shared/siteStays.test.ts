import { describe, expect, it } from 'vitest';
import { compareStays, echoes, hasBegun, linkKeyOf, mayBeGuest, nextLinkKey, nightRuns, nightsAhead, siteLink, toldNow, worthTelling } from './siteStays';

const today = '2030-01-05';
const stay = (start: string, end: string, more: { uid?: string; title?: string; link?: string; seenAt?: number } = {}) => ({ start, end, seenAt: 100, ...more });
const told = (start: string, end: string, since = 50) => ({ start, end, since });
const found = (site: string, stays: ReturnType<typeof stay>[], list: ReturnType<typeof told>[]) => [...echoes(site, stays, list, today)].map(item => `${item.start} ${item.end}`);

describe('our own nights, sent back', () => {
  it('knows them when they are what the site was told before', () => {
    expect(found('booking_com', [stay('2030-01-10', '2030-01-13', { title: 'CLOSED - Not available' })], [told('2030-01-10', '2030-01-13')])).toEqual(['2030-01-10 2030-01-13']);
  });
  it('is never a guest booked before the site could know, inside our nights, or across their edge', () => {
    const list = [told('2030-01-10', '2030-01-13')];
    expect(found('booking_com', [stay('2030-01-10', '2030-01-13', { seenAt: 40 })], list)).toEqual([]);
    expect(found('booking_com', [stay('2030-01-10', '2030-01-12')], list)).toEqual([]);
    expect(found('booking_com', [stay('2030-01-11', '2030-01-13')], list)).toEqual([]);
    expect(found('booking_com', [stay('2030-01-10', '2030-01-14')], list)).toEqual([]);
  });
  it('is never a reservation the site names itself', () => {
    const list = [told('2030-01-10', '2030-01-13')];
    expect(found('airbnb', [stay('2030-01-10', '2030-01-13', { title: 'Reserved', link: 'https://www.airbnb.com/hosting/reservations/details/X' })], list)).toEqual([]);
    expect(found('expedia', [stay('2030-01-10', '2030-01-13', { title: 'Reserved - Dana' })], list)).toEqual([]);
  });
  it('knows neighbours joined into one, one cut into pieces, and a stay that already began', () => {
    expect(found('agoda', [stay('2030-01-10', '2030-01-15')], [told('2030-01-10', '2030-01-13'), told('2030-01-13', '2030-01-15')])).toEqual(['2030-01-10 2030-01-15']);
    expect(found('agoda', [stay('2030-01-10', '2030-01-11'), stay('2030-01-11', '2030-01-13')], [told('2030-01-10', '2030-01-13')])).toHaveLength(2);
    expect(found('agoda', [stay('2030-01-05', '2030-01-08')], [told('2030-01-02', '2030-01-08')])).toEqual(['2030-01-05 2030-01-08']);
    // A gap between two of ours is not ours.
    expect(found('agoda', [stay('2030-01-10', '2030-01-15')], [told('2030-01-10', '2030-01-12'), told('2030-01-13', '2030-01-15')])).toEqual([]);
  });
});

describe('two reads of one calendar', () => {
  it('tells moved, gone and new apart, and doesn\'t mind new ids for the same nights', () => {
    const known = [stay('2030-01-10', '2030-01-12', { uid: 'a' }), stay('2030-02-01', '2030-02-03', { uid: 'b' }), stay('2030-03-01', '2030-03-03', { uid: 'c' })];
    const feed = [{ start: '2030-01-10', end: '2030-01-12', uid: 'new-id' }, { start: '2030-02-02', end: '2030-02-05', uid: 'b' }, { start: '2030-04-01', end: '2030-04-02', uid: 'd' }];
    const { same, moved, gone, added } = compareStays(known, feed, today);
    expect(same.map(pair => pair.was.uid)).toEqual(['a']);
    expect(moved.map(pair => [pair.was.start, pair.now.start])).toEqual([['2030-02-01', '2030-02-02']]);
    expect(gone.map(item => item.uid)).toEqual(['c']);
    expect(added.map(item => item.uid)).toEqual(['d']);
  });
  it('sees a stay as the same when the site drops the nights that passed', () => {
    expect(compareStays([stay('2030-01-02', '2030-01-08')], [{ start: '2030-01-05', end: '2030-01-08' }], today)).toMatchObject({ same: [expect.anything()], gone: [], added: [] });
  });
  it('trusts no id that several events share', () => {
    expect(compareStays([stay('2030-01-10', '2030-01-12', { uid: 'x' })], [{ start: '2030-02-01', end: '2030-02-02', uid: 'x' }, { start: '2030-03-01', end: '2030-03-02', uid: 'x' }], today)).toMatchObject({ moved: [], gone: [expect.anything()] });
  });
});

it('tells a guest from closed nights only where the site says so', () => {
  const dates = ['2030-01-06', '2030-01-08'] as const;
  expect(mayBeGuest('airbnb', stay(...dates, { title: 'Airbnb (Not available)' }))).toBe(false);
  expect(mayBeGuest('airbnb', stay(...dates, { title: 'Reserved' }))).toBe(true);
  expect(mayBeGuest('booking_com', stay(...dates, { title: 'CLOSED - Not available' }))).toBe(true);
  expect(mayBeGuest('booking_com', stay('2030-01-06', '2030-06-08'))).toBe(false);
  expect(mayBeGuest('airbnb', stay('2030-01-06', '2030-06-08', { link: 'https://www.airbnb.com/hosting/reservations/details/X' }))).toBe(true);
  expect(hasBegun('airbnb', stay('2030-01-03', '2030-01-08'), today)).toBe(true);
  expect(hasBegun('airbnb', stay('2030-01-06', '2030-01-08'), today)).toBe(false);
  expect(worthTelling('booking_com', stay('2030-01-06', '2030-06-08'), today)).toBe(false);
});

it('counts nights from today to a good year ahead', () => {
  expect(nightsAhead({ start: '2030-01-03', end: '2030-01-07' }, today)).toEqual(['2030-01-05', '2030-01-06']);
  expect(nightsAhead({ start: '2030-01-01', end: '2030-01-05' }, today)).toEqual([]);
  expect(nightsAhead({ start: '2030-01-01', end: '2035-01-05' }, today)).toHaveLength(400);
  expect(nightRuns(['2030-01-03', '2030-01-01', '2030-01-02', '2030-01-06'])).toEqual([{ start: '2030-01-01', end: '2030-01-04' }, { start: '2030-01-06', end: '2030-01-07' }]);
});

it('remembers what a site was told for six hours after it changed', () => {
  const hour = 3_600_000;
  const first = toldNow([], [{ start: '2030-01-10', end: '2030-01-12' }], 0, () => undefined);
  expect(first).toEqual([{ start: '2030-01-10', end: '2030-01-12', since: 0 }]);
  const second = toldNow(first, [], hour, () => undefined);
  expect(second).toEqual([{ start: '2030-01-10', end: '2030-01-12', since: 0, until: 7 * hour }]);
  expect(toldNow(second, [], 8 * hour, () => undefined)).toEqual([]);
  expect(toldNow(second, [{ start: '2030-01-10', end: '2030-01-12' }], 2 * hour, () => undefined)).toEqual(first);
});

it('gives each site its own place in our links', () => {
  expect(nextLinkKey('airbnb', [])).toBe('airbnb');
  expect(nextLinkKey('airbnb', ['airbnb', 'airbnb-2'])).toBe('airbnb-3');
  expect([linkKeyOf('airbnb-2'), linkKeyOf('trip_com'), linkKeyOf(null), linkKeyOf('other')]).toEqual(['airbnb-2', 'trip_com', '', '']);
});

it('opens only the site\'s own reservation page', () => {
  expect(siteLink('airbnb', 'https://www.airbnb.co.uk/hosting/reservations/details/X')).toBeTruthy();
  expect(siteLink('airbnb', 'https://airbnb.com.evil.example/reservations/X')).toBeUndefined();
  expect(siteLink('google', 'https://google.com/booking')).toBeUndefined();
  expect(siteLink('airbnb', undefined)).toBeUndefined();
});
