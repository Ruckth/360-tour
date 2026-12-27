import { canonicalPhone } from '../phone';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { RESORT_OFFSET_MS, RESORT_TIME_ZONE } from '../time';

/**
 * The guest's own clock, without `Intl`: zone-aware helpers returned UTC clock times in the Convex
 * production runtime (shared/time). Offsets and summer-time rules are the ones in force from 2026.
 * `zones.test.ts` holds them to Node's `Intl`.
 */

type Rule = 'none' | 'eu' | 'us' | 'au' | 'lordHowe' | 'nz' | 'israel' | 'alwaysSummer';
type Zone = { std: number; rule: Rule };

const table = new Map<string, Zone>();
/** `names` share one standard offset (minutes east of UTC) and one summer-time rule. */
function add(std: number, rule: Rule, names: string) {
	for (const name of names.trim().split(/\s+/)) table.set(name, { std, rule });
}
const europe = (names: string) => names.trim().split(/\s+/).map((name) => `Europe/${name}`).join(' ');
const america = (names: string) => names.trim().split(/\s+/).map((name) => `America/${name}`).join(' ');
const asia = (names: string) => names.trim().split(/\s+/).map((name) => `Asia/${name}`).join(' ');
const australia = (names: string) => names.trim().split(/\s+/).map((name) => `Australia/${name}`).join(' ');

// Europe
add(0, 'eu', `${europe('London Belfast Dublin Guernsey Isle_of_Man Jersey Lisbon')} Atlantic/Canary Atlantic/Madeira Atlantic/Faroe Atlantic/Faeroe`);
add(0, 'none', 'Atlantic/Reykjavik');
add(-60, 'eu', 'Atlantic/Azores');
add(60, 'eu', `${europe(`Amsterdam Andorra Belgrade Berlin Bratislava Brussels Budapest Busingen Copenhagen Gibraltar Ljubljana Luxembourg
	Madrid Malta Monaco Oslo Paris Podgorica Prague Rome San_Marino Sarajevo Skopje Stockholm Tirane Vaduz Vatican Vienna Warsaw Zagreb Zurich`)}
	Arctic/Longyearbyen Africa/Ceuta`);
add(120, 'eu', `${europe('Athens Bucharest Chisinau Tiraspol Helsinki Kyiv Kiev Uzhgorod Zaporozhye Mariehamn Nicosia Riga Sofia Tallinn Vilnius')} ${asia('Nicosia Famagusta')}`);
add(120, 'none', 'Europe/Kaliningrad');
add(180, 'none', europe('Istanbul Minsk Moscow Simferopol Kirov Volgograd'));
add(240, 'none', europe('Astrakhan Samara Saratov Ulyanovsk'));
add(120, 'israel', asia('Jerusalem Tel_Aviv'));

// Africa, the Gulf and Asia
add(120, 'none', 'Africa/Johannesburg');
add(180, 'none', asia('Riyadh Qatar Kuwait Bahrain Amman'));
add(240, 'none', asia('Dubai Muscat Tbilisi Yerevan Baku'));
add(300, 'none', asia('Yekaterinburg Karachi Tashkent Samarkand Almaty Qostanay Aqtau Aqtobe Atyrau Oral Qyzylorda'));
add(330, 'none', asia('Kolkata Calcutta Colombo'));
add(345, 'none', asia('Kathmandu Katmandu'));
add(360, 'none', asia('Omsk Urumqi Kashgar Dhaka Dacca'));
add(390, 'none', asia('Yangon Rangoon'));
add(420, 'none', asia('Bangkok Ho_Chi_Minh Saigon Phnom_Penh Vientiane Jakarta Pontianak Barnaul Novosibirsk Tomsk Novokuznetsk Krasnoyarsk'));
add(480, 'none', asia('Shanghai Chongqing Chungking Harbin Hong_Kong Macau Macao Taipei Singapore Kuala_Lumpur Kuching Manila Makassar Irkutsk'));
add(540, 'none', asia('Tokyo Seoul Jayapura Chita Yakutsk Khandyga'));
add(600, 'none', asia('Vladivostok Ust-Nera'));
add(660, 'none', asia('Magadan Sakhalin Srednekolymsk'));
add(720, 'none', asia('Kamchatka Anadyr'));

// Australia and New Zealand
add(480, 'none', australia('Perth West'));
add(525, 'none', 'Australia/Eucla');
add(570, 'none', australia('Darwin North'));
add(570, 'au', australia('Adelaide South Broken_Hill Yancowinna'));
add(600, 'none', australia('Brisbane Queensland Lindeman'));
add(600, 'au', `${australia('Sydney Melbourne Canberra ACT NSW Victoria Hobart Tasmania Currie')} Antarctica/Macquarie`);
add(630, 'lordHowe', australia('Lord_Howe LHI'));
add(720, 'nz', 'Pacific/Auckland');
add(765, 'nz', 'Pacific/Chatham');

// United States and Canada
add(-600, 'none', 'Pacific/Honolulu US/Hawaii');
add(-600, 'us', `${america('Adak Atka')} US/Aleutian`);
add(-540, 'us', `${america('Anchorage Juneau Sitka Yakutat Nome Metlakatla')} US/Alaska`);
add(-480, 'us', `${america('Los_Angeles')} US/Pacific`);
add(-420, 'none', `${america('Phoenix Creston Dawson_Creek Fort_Nelson Whitehorse Dawson')} US/Arizona Canada/Yukon`);
add(-420, 'us', `${america('Denver Boise Cambridge_Bay Shiprock')} US/Mountain`);
add(-360, 'none', `${america('Regina Swift_Current')} Canada/Saskatchewan`);
add(-360, 'us', `${america(`Chicago Indiana/Knox Indiana/Tell_City Knox_IN Menominee North_Dakota/Beulah North_Dakota/Center North_Dakota/New_Salem
	Rankin_Inlet Resolute`)} US/Central US/Indiana-Starke`);
add(-300, 'none', america('Atikokan Coral_Harbour'));
add(-300, 'us', `${america(`New_York Detroit Kentucky/Louisville Louisville Kentucky/Monticello Indiana/Indianapolis Indianapolis Fort_Wayne
	Indiana/Marengo Indiana/Petersburg Indiana/Vevay Indiana/Vincennes Indiana/Winamac Toronto Montreal Nipigon Thunder_Bay Iqaluit Pangnirtung`)}
	US/Eastern US/Michigan US/East-Indiana Canada/Eastern`);
add(-240, 'none', america('Blanc-Sablon'));
add(-240, 'us', `${america('Halifax Glace_Bay Goose_Bay Moncton')} Canada/Atlantic`);
add(-210, 'us', `${america('St_Johns')} Canada/Newfoundland`);
// British Columbia, Alberta, Manitoba and the Northwest Territories stopped changing their clocks in 2026.
add(-480, 'alwaysSummer', `${america('Vancouver')} Canada/Pacific`);
add(-420, 'alwaysSummer', `${america('Edmonton Yellowknife Inuvik')} Canada/Mountain`);
add(-360, 'alwaysSummer', `${america('Winnipeg Rainy_River')} Canada/Central`);

const HOUR = 3_600_000;
/** 00:00 UTC on the nth (from 1) `weekday` (0 = Sunday) of a month (from 0); `n` of -1 is the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number) {
	if (n < 0) {
		const last = Date.UTC(year, month + 1, 0);
		return last - ((new Date(last).getUTCDay() - weekday + 7) % 7) * 24 * HOUR;
	}
	const first = Date.UTC(year, month, 1);
	return first + (((weekday - new Date(first).getUTCDay() + 7) % 7) + (n - 1) * 7) * 24 * HOUR;
}

/** Minutes summer time adds at `instant`. */
function summerShift({ std, rule }: Zone, instant: number): number {
	const year = new Date(instant).getUTCFullYear();
	/** The UTC instant of a clock time `hours` after midnight on `day`, on a clock `offset` minutes ahead. */
	const at = (day: number, hours: number, offset: number) => day + hours * HOUR - offset * 60_000;
	const northern = (start: number, end: number) => instant >= start && instant < end;
	const southern = (start: number, end: number) => instant >= start || instant < end;
	switch (rule) {
		case 'none': return 0;
		case 'eu': return northern(at(nthWeekday(year, 2, 0, -1), 1, 0), at(nthWeekday(year, 9, 0, -1), 1, 0)) ? 60 : 0;
		case 'alwaysSummer':
			if (instant >= Date.UTC(2026, 9, 1)) return 60;
		// falls through: before the change they followed the United States rule.
		case 'us': return northern(at(nthWeekday(year, 2, 0, 2), 2, std), at(nthWeekday(year, 10, 0, 1), 2, std + 60)) ? 60 : 0;
		case 'au': return southern(at(nthWeekday(year, 9, 0, 1), 2, std), at(nthWeekday(year, 3, 0, 1), 3, std + 60)) ? 60 : 0;
		case 'lordHowe': return southern(at(nthWeekday(year, 9, 0, 1), 2, std), at(nthWeekday(year, 3, 0, 1), 2, std + 30)) ? 30 : 0;
		// New Zealand and the Chatham Islands change at the same instant: 02:00 standard time in New Zealand.
		case 'nz': return southern(at(nthWeekday(year, 8, 0, -1), 2, 720), at(nthWeekday(year, 3, 0, 1), 2, 720)) ? 60 : 0;
		// From the Friday before the last Sunday of March to the last Sunday of October.
		case 'israel': return northern(at(nthWeekday(year, 2, 0, -1) - 48 * HOUR, 2, std), at(nthWeekday(year, 9, 0, -1), 2, std + 60)) ? 60 : 0;
	}
}

export const isKnownZone = (zone: string): boolean => table.has(zone);

/** Every zone name the table knows. */
export const knownZones = (): string[] => [...table.keys()];

/** Minutes east of UTC in `zone` at `instant`. A zone the table doesn't know reads as resort time. */
export function zoneOffset(zone: string, instant: number): number {
	const entry = table.get(zone);
	return entry ? entry.std + summerShift(entry, instant) : RESORT_OFFSET_MS / 60_000;
}

/** The biggest city's zone of each country guests come from. */
export const COUNTRY_ZONES: Record<string, string> = {
	AD: 'Europe/Andorra', AE: 'Asia/Dubai', AL: 'Europe/Tirane', AM: 'Asia/Yerevan', AT: 'Europe/Vienna', AU: 'Australia/Sydney', AX: 'Europe/Mariehamn',
	AZ: 'Asia/Baku', BA: 'Europe/Sarajevo', BD: 'Asia/Dhaka', BE: 'Europe/Brussels', BG: 'Europe/Sofia', BH: 'Asia/Bahrain', BY: 'Europe/Minsk',
	CA: 'America/Toronto', CH: 'Europe/Zurich', CN: 'Asia/Shanghai', CY: 'Asia/Nicosia', CZ: 'Europe/Prague', DE: 'Europe/Berlin', DK: 'Europe/Copenhagen',
	EE: 'Europe/Tallinn', ES: 'Europe/Madrid', FI: 'Europe/Helsinki', FO: 'Atlantic/Faroe', FR: 'Europe/Paris', GB: 'Europe/London', GE: 'Asia/Tbilisi',
	GG: 'Europe/Guernsey', GI: 'Europe/Gibraltar', GR: 'Europe/Athens', HK: 'Asia/Hong_Kong', HR: 'Europe/Zagreb', HU: 'Europe/Budapest',
	ID: 'Asia/Jakarta', IE: 'Europe/Dublin', IL: 'Asia/Jerusalem', IM: 'Europe/Isle_of_Man', IN: 'Asia/Kolkata', IS: 'Atlantic/Reykjavik',
	IT: 'Europe/Rome', JE: 'Europe/Jersey', JO: 'Asia/Amman', JP: 'Asia/Tokyo', KH: 'Asia/Phnom_Penh', KR: 'Asia/Seoul', KW: 'Asia/Kuwait',
	KZ: 'Asia/Almaty', LA: 'Asia/Vientiane', LI: 'Europe/Vaduz', LK: 'Asia/Colombo', LT: 'Europe/Vilnius', LU: 'Europe/Luxembourg', LV: 'Europe/Riga',
	MC: 'Europe/Monaco', MD: 'Europe/Chisinau', ME: 'Europe/Podgorica', MK: 'Europe/Skopje', MM: 'Asia/Yangon', MO: 'Asia/Macau', MT: 'Europe/Malta',
	MY: 'Asia/Kuala_Lumpur', NL: 'Europe/Amsterdam', NO: 'Europe/Oslo', NP: 'Asia/Kathmandu', NZ: 'Pacific/Auckland', OM: 'Asia/Muscat',
	PH: 'Asia/Manila', PK: 'Asia/Karachi', PL: 'Europe/Warsaw', PT: 'Europe/Lisbon', QA: 'Asia/Qatar', RO: 'Europe/Bucharest', RS: 'Europe/Belgrade',
	RU: 'Europe/Moscow', SA: 'Asia/Riyadh', SE: 'Europe/Stockholm', SG: 'Asia/Singapore', SI: 'Europe/Ljubljana', SJ: 'Arctic/Longyearbyen',
	SK: 'Europe/Bratislava', SM: 'Europe/San_Marino', TH: RESORT_TIME_ZONE, TR: 'Europe/Istanbul', TW: 'Asia/Taipei', UA: 'Europe/Kyiv',
	US: 'America/New_York', UZ: 'Asia/Tashkent', VA: 'Europe/Vatican', VN: 'Asia/Ho_Chi_Minh', XK: 'Europe/Belgrade', ZA: 'Africa/Johannesburg',
};

/** The zone a phone number suggests: its country's biggest city. Undefined for an unreadable number or another country. */
export function phoneZone(phone: string): string | undefined {
	const e164 = canonicalPhone(phone);
	const country = e164 ? parsePhoneNumberFromString(e164)?.country : undefined;
	return country ? COUNTRY_ZONES[country] : undefined;
}

/** Old zone names, by the city people call it today. */
const CITY_NAMES: Record<string, string> = {
	Calcutta: 'Kolkata', Saigon: 'Ho Chi Minh City', Ho_Chi_Minh: 'Ho Chi Minh City', Katmandu: 'Kathmandu', Rangoon: 'Yangon', Kiev: 'Kyiv',
	Faeroe: 'Faroe', Chungking: 'Chongqing', Dacca: 'Dhaka', Macao: 'Macau', Knox_IN: 'Knox', Coral_Harbour: 'Atikokan',
};

/** The city a known zone is named after, as staff read it ("London"); undefined for unknown names and country-wide aliases. */
export function cityOf(zone: string): string | undefined {
	if (!isKnownZone(zone) || /^(US|Canada)\//.test(zone)) return undefined;
	const last = zone.slice(zone.lastIndexOf('/') + 1);
	return CITY_NAMES[last] ?? last.replaceAll('_', ' ');
}
