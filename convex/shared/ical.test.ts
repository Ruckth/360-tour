import { describe, expect, it } from 'vitest';
import { airbnb, airbnbClosed, airbnbReserved, bookingClosed, bookingCom, odd, zoned, zonedStay } from '../testing/siteCalendars.test-support';
import { assertSafeIcalUrl, readCalendar } from './ical';

const ranges = (feed: string) => readCalendar(feed).stays.map(stay => `${stay.start} ${stay.end}`);

describe('reading another site\'s calendar', () => {
  it('reads all-day ranges with an exclusive end, the title and the reservation\'s address over folded lines', () => {
    expect(readCalendar(airbnb(airbnbReserved('2030-01-08', '2030-01-11'), airbnbClosed('2030-02-01', '2030-02-03')))).toEqual({
      stays: [
        { start: '2030-01-08', end: '2030-01-11', uid: 'hmtest0001-0a1b2c3d@airbnb.com', title: 'Reserved', link: 'https://www.airbnb.com/hosting/reservations/details/HMTEST0001' },
        { start: '2030-02-01', end: '2030-02-03', uid: 'closed1@airbnb.com', title: 'Airbnb (Not available)' },
      ], skipped: [], cancelled: [],
    });
    expect(ranges(bookingCom(bookingClosed('2030-01-08', '2030-01-11')))).toEqual(['2030-01-08 2030-01-11']);
  });

  it('leaves out cancelled events and says which they were', () => {
    const feed = airbnb(airbnbReserved('2030-01-01', '2030-01-04'), odd('DTSTART;VALUE=DATE:20300105', 'DTEND;VALUE=DATE:20300107', 'UID:gone@site.example', 'STATUS:CANCELLED'));
    expect(ranges(feed)).toEqual(['2030-01-01 2030-01-04']);
    expect(readCalendar(feed).cancelled).toEqual(['gone@site.example']);
  });

  it('leaves out our own events when a site sends them back with our id', () => {
    expect(ranges(airbnb(odd('DTSTART;VALUE=DATE:20300105', 'DTEND;VALUE=DATE:20300107', 'UID:booking-abc@spinandstay.com', 'SUMMARY:Reserved'), airbnbReserved('2030-03-01', '2030-03-02')))).toEqual(['2030-03-01 2030-03-02']);
  });

  it.each([
    ['times in the site\'s zone', zoned(zonedStay('2030-01-08', '2030-01-11', 'Dana')), '2030-01-08 2030-01-11'],
    ['a quoted zone with a colon', airbnb(odd('DTSTART;TZID="GMT+07:00":20300108T140000', 'DTEND;TZID="GMT+07:00":20300110T120000')), '2030-01-08 2030-01-10'],
    ['UTC times, on the resort\'s clock', airbnb(odd('DTSTART:20300107T200000Z', 'DTEND:20300110T040000Z')), '2030-01-08 2030-01-10'],
    ['a few hours on one day', airbnb(odd('DTSTART:20300108T090000Z', 'DTEND:20300108T100000Z')), '2030-01-08 2030-01-09'],
    ['an end late in the evening', airbnb(odd('DTSTART:20300108T000000', 'DTEND:20300109T235900')), '2030-01-08 2030-01-10'],
    ['no end', airbnb(odd('DTSTART;VALUE=DATE:20300108')), '2030-01-08 2030-01-09'],
    ['the same day as end', airbnb(odd('DTSTART;VALUE=DATE:20300108', 'DTEND;VALUE=DATE:20300108')), '2030-01-08 2030-01-09'],
    ['a length', airbnb(odd('DTSTART;VALUE=DATE:20300108', 'DURATION:P3D')), '2030-01-08 2030-01-11'],
  ])('takes over %s', (_name, feed, range) => {
    expect(readCalendar(feed)).toMatchObject({ stays: [expect.anything()], skipped: [] });
    expect(ranges(feed)).toEqual([range]);
  });

  it('one odd event never stops the rest, and is named', () => {
    const { stays, skipped } = readCalendar(airbnb(
      airbnbReserved('2030-01-08', '2030-01-11'),
      odd('SUMMARY:Pool party', 'UID:a'),
      odd('DTSTART;VALUE=DATE:20300230', 'SUMMARY:Bad month'),
      odd('DTSTART;VALUE=DATE:20300210', 'DTEND;VALUE=DATE:20300205', 'SUMMARY:Backwards'),
      odd('DTSTART;VALUE=DATE:20300301', 'DTEND;VALUE=DATE:20300302', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Cleaning'),
    ));
    expect(stays.map(stay => stay.start)).toEqual(['2030-01-08', '2030-03-01']);
    expect(skipped).toEqual([
      { why: 'no_date', title: 'Pool party', uid: 'a' }, { why: 'no_date', title: 'Bad month' },
      { why: 'bad_dates', date: '2030-02-10', title: 'Backwards' }, { why: 'repeats', date: '2030-03-01', title: 'Cleaning' },
    ]);
  });

  const event = (start: string, end: string, ...extra: string[]) =>
    ['BEGIN:VEVENT', `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`, ...extra, 'END:VEVENT'];

  it('rejects truncated or malformed calendar structure instead of returning no dates', () => {
    const complete = [...event('20300101', '20300102'), ...event('20300103', '20300104')];
    const malformed = {
      'truncated after several complete events': ['BEGIN:VCALENDAR', ...complete, 'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20300110'],
      'calendar-only truncation': ['BEGIN:VCALENDAR', ...complete],
      'unexpected end marker': ['BEGIN:VCALENDAR', 'END:VEVENT', 'END:VCALENDAR'],
      'mismatched end marker': ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'END:VALARM', 'END:VCALENDAR'],
      'nested VEVENT': ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', ...event('20300101', '20300102'), 'END:VEVENT', 'END:VCALENDAR'],
      'no calendar envelope': event('20300101', '20300102'),
      'content after the calendar is truncated': ['BEGIN:VCALENDAR', 'END:VCALENDAR', 'BEGIN:VCALENDAR', ...complete],
      empty: [''],
      'lowercase truncated event': ['BEGIN:VCALENDAR', 'begin:vevent', 'DTSTART;VALUE=DATE:20300110', 'END:VCALENDAR'],
    };
    for (const [name, lines] of Object.entries(malformed)) expect(() => readCalendar(lines.join('\r\n')), name).toThrow('Malformed calendar');
  });

  it('accepts a well-formed empty calendar and valid nested components', () => {
    expect(ranges('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n')).toEqual([]);
    expect(ranges(['\uFEFFBEGIN:VCALENDAR',
      ...event('20300110', '20300112', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'STATUS:CANCELLED', 'END:VALARM'),
      'END:VCALENDAR', ''].join('\n'))).toEqual(['2030-01-10 2030-01-12']);
  });
});

describe('the address of a calendar', () => {
  it('refuses private or insecure addresses, and our own link', () => {
    for (const url of ['http://example.com/a.ics', 'https://localhost/a.ics', 'https://127.0.0.1/a.ics', 'https://user:secret@example.com/a.ics', 'nonsense', 'https://own.example.com/ical/export?token=abc']) {
      expect(() => assertSafeIcalUrl(url), url).toThrow();
    }
    expect(assertSafeIcalUrl('https://example.com/calendar.ics')).toBe('https://example.com/calendar.ics');
    expect(assertSafeIcalUrl(' webcal://example.com/calendar.ics ')).toBe('https://example.com/calendar.ics');
  });
});
