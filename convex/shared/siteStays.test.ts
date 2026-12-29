import { describe, expect, it } from 'vitest';
import {
  compareStays, firstEcho, guestDates, guestNights, hasBegun, hearing, heldNights, linkKeyOf, mayBeGuest, nextEcho, nextLinkKey, nightRuns, nightsAhead, siteLink, toldNow, worthTelling
} from './siteStays';

const today = '2030-01-05';
const stay = (start: string, end: string, more: { uid?: string; title?: string; link?: string; seenAt?: number } = {}) => ({ start, end, seenAt: 100, ...more });
const hour = 3_600_000;

describe('whose night it is', () => {
  const at = (told: Parameters<typeof hearing>[0], now = 0) => hearing(told, today, now)('2030-01-10');
  const range = { start: '2030-01-10', end: '2030-01-12' };
  it('is ours when the site was told before it first lists the night, else its own', () => {
    expect(firstEcho(at([range]), false)).toBe('sure');
    expect(firstEcho(at([]), false)).toBeUndefined();
    // Only the first link told it, and nobody knows who reads that.
    expect(firstEcho(at([]), true)).toBe('unsure');
    expect(nextEcho('unsure', at([range]), 0)).toBe('unsure');
    // It has its own link now, heard that the night is open, and still lists it.
    expect(nextEcho('unsure', at([{ ...range, until: hour }], 2 * hour), 0)).toBe('again');
  });
  it('is perhaps sold there when it stays after the site heard that it is open', () => {
    expect(nextEcho('sure', at([range]), 0)).toBe('sure');
    expect(nextEcho('sure', at([{ ...range, until: hour }]), 0)).toBe('sure');
    const heard = at([{ ...range, until: hour }], 2 * hour);
    expect(nextEcho('sure', heard, 0)).toBe('again');
    expect(nextEcho('again', heard, 11 * hour)).toBe('again');
    expect(nextEcho('again', heard, 12 * hour)).toBeUndefined();
    // A slow site shows it only after we took it back.
    expect(firstEcho(heard, false)).toBe('again');
  });
  it('never changes once the site had it first', () => {
    expect(nextEcho(undefined, at([range]), 0)).toBeUndefined();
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

it('keeps every night of a dropped stay for the wait, then only tonight', () => {
  const dropped = { ...stay('2030-01-04', '2030-01-08'), left: true, keptUntil: 6 * hour };
  expect(heldNights('agoda', dropped, today, 0)).toHaveLength(3);
  expect(heldNights('agoda', dropped, today, 6 * hour)).toEqual([today]);
  expect(heldNights('agoda', { ...dropped, open: true }, today, 0)).toEqual([]);
});

it('reads the guest\'s own dates out of a range joined with ours', () => {
  const joined = { ...stay('2030-01-10', '2030-01-15'), ours: [{ start: '2030-01-10', end: '2030-01-13' }] };
  expect(guestDates(joined, today)).toEqual({ start: '2030-01-13', end: '2030-01-15' });
  expect(guestNights('agoda', joined, today, 0)).toEqual(['2030-01-13', '2030-01-14']);
});

it('remembers what a site was told night by night, and since when it is open', () => {
  const night = { start: '2030-01-10', end: '2030-01-12' }, next = { start: '2030-01-12', end: '2030-01-13' };
  // Neighbours are kept as one range.
  const both = [{ start: '2030-01-10', end: '2030-01-13', since: 0 }];
  expect(toldNow([], [night, next], 0, today)).toEqual(both);
  // Unless one was told later than the other.
  expect(toldNow([{ ...night, since: 0 }], [night, next], hour, today)).toEqual([{ ...night, since: 0 }, { ...next, since: hour }]);
  const kept = { ...next, since: 0 }, ended = toldNow(both, [next], hour, today);
  expect(ended).toEqual([{ ...night, until: 2 * hour }, kept]);
  expect(toldNow(ended, [next], 13 * hour, today)).toEqual([{ ...night, until: 2 * hour }, kept]);
  expect(toldNow(ended, [next], 14 * hour, today)).toEqual([kept]);
  expect(toldNow(ended, [night, next], 3 * hour, today)).toEqual([{ ...night, since: 3 * hour }, kept]);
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
