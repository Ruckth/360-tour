import { describe, expect, it } from 'vitest';
import { cityOf, COUNTRY_ZONES, isKnownZone, knownZones, phoneZone, zoneOffset } from './zones';

/** Changed their clock rules in 2026, after the zone data Node ships with. */
const NEWER_THAN_NODE = ['America/Vancouver', 'Canada/Pacific', 'America/Edmonton', 'America/Yellowknife', 'America/Inuvik', 'Canada/Mountain', 'America/Winnipeg', 'America/Rainy_River', 'Canada/Central'];

function intlOffsets(zone: string) {
	const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
	return (instant: number) => {
		const name = format.formatToParts(instant).find((part) => part.type === 'timeZoneName')!.value;
		const [, sign, hours, minutes] = /^GMT(?:([+-])(\d\d):(\d\d))?$/.exec(name)!;
		return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
	};
}

const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);
const END = Date.UTC(2029, 0, 1);

describe('zones', () => {
	it('matches Intl in every zone it knows from 2026 to 2028, to the quarter hour around each change', () => {
		const wrong: string[] = [];
		for (const zone of knownZones()) {
			if (NEWER_THAN_NODE.includes(zone)) continue;
			const expected = intlOffsets(zone);
			const check = (instant: number) => {
				if (zoneOffset(zone, instant) !== expected(instant)) wrong.push(`${zone} ${new Date(instant).toISOString()}`);
			};
			let previous = expected(START);
			for (let instant = START; instant < END; instant += 24 * HOUR) {
				check(instant);
				const now = expected(instant);
				if (now !== previous) {
					for (let step = instant - 24 * HOUR; step <= instant; step += HOUR / 4) check(step);
					previous = now;
				}
				if (wrong.length > 20) break;
			}
		}
		expect(wrong).toEqual([]);
	}, 60_000);

	it('keeps summer time all year where the clocks stopped changing in 2026', () => {
		for (const [zone, offset] of [['America/Vancouver', -420], ['America/Edmonton', -360], ['America/Inuvik', -360], ['America/Winnipeg', -300]] as const) {
			expect(zoneOffset(zone, Date.UTC(2026, 0, 15))).toBe(offset - 60);
			for (const instant of [Date.UTC(2026, 6, 15), Date.UTC(2027, 0, 15), Date.UTC(2028, 6, 15)]) expect(zoneOffset(zone, instant)).toBe(offset);
		}
	});

	it('knows every zone of the countries guests come from', () => {
		const countries = `AD AL AM AT AZ BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GE GI GG GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT
			RO RS RU SE SI SJ SK SM TR UA VA AX IL AE SA QA KW BH OM JO IN CN HK MO TW SG MY JP KR AU NZ US CA ZA TH LA KH MM VN ID PH LK NP BD PK KZ UZ`.split(/\s+/);
		const missing = countries.flatMap((country) => {
			const locale = new Intl.Locale(`und-${country}`) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };
			return (locale.getTimeZones?.() ?? locale.timeZones ?? []).filter((zone) => !isKnownZone(zone));
		});
		expect(missing).toEqual([]);
	});

	it('knows old and new spellings, and nothing else', () => {
		for (const zone of ['Asia/Calcutta', 'Asia/Kolkata', 'Europe/Kiev', 'Europe/Kyiv', 'Asia/Saigon', 'US/Eastern']) expect(isKnownZone(zone)).toBe(true);
		for (const zone of ['', 'UTC', 'Europe/Nowhere', 'constructor', 'toString']) expect(isKnownZone(zone)).toBe(false);
		expect(zoneOffset('Europe/Nowhere', START)).toBe(420);
	});

	it('takes a zone from the phone country', () => {
		expect(phoneZone('+66 81 000 0001')).toBe('Asia/Bangkok');
		expect(phoneZone('081 000 0001')).toBe('Asia/Bangkok');
		expect(phoneZone('+49 30 901820')).toBe('Europe/Berlin');
		expect(phoneZone('+44 20 7946 0000')).toBe('Europe/London');
		expect(phoneZone('+1 212 555 0100')).toBe('America/New_York');
		expect(phoneZone('+1 416 555 0100')).toBe('America/Toronto');
		expect(phoneZone('call me')).toBeUndefined();
		expect(phoneZone('')).toBeUndefined();
	});

	it('every phone country points at a known zone and each zone has a city to read', () => {
		expect(Object.values(COUNTRY_ZONES).filter((zone) => !isKnownZone(zone) || !cityOf(zone))).toEqual([]);
		expect(cityOf('Europe/London')).toBe('London');
		expect(cityOf('America/New_York')).toBe('New York');
		expect(cityOf('Asia/Calcutta')).toBe('Kolkata');
		expect(cityOf('US/Eastern')).toBeUndefined();
		expect(cityOf('Europe/Nowhere')).toBeUndefined();
	});
});
