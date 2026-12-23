import { describe, expect, it } from 'vitest';
import { guestStayDates } from '../../convex/shared/guestStayDates';

const TODAY = '2026-12-23';
const read = (message: string) => { const dates = guestStayDates(message, TODAY); return dates && `${dates.checkIn} ${dates.checkOut}`; };
const JAN = '2027-01-10 2027-01-12';

describe('guestStayDates', () => {
	it.each([
		['Is Pool Villa free 10–12 January for 2? How much?', JAN],
		['10-12 Jan', JAN], ['10 to 12 January 2027', JAN], ['January 10-12', JAN], ['Jan 10 to Jan 12', JAN], ['from the 10th to the 12th of January', JAN], ['10 January until 12 January', JAN],
		['Fri 10 - Sun 12 January', JAN], ['Check in Jan 10, check out Jan 12', JAN], ['arriving 10 January and leaving 12 January', JAN], ['2027-01-10 to 2027-01-12', JAN], ['check-in 2027-01-10, check-out 2027-01-12', JAN],
		['30 Dec to 2 Jan', '2026-12-30 2027-01-02'], ['December 30 - January 2, 2027', '2026-12-30 2027-01-02'], ['5-8 December', '2027-12-05 2027-12-08'],
		['10 January for 2 nights', JAN], ['2 nights from January 10', JAN], ['tomorrow for 3 nights', '2026-12-24 2026-12-27'],
		['Pool Villa ว่างวันที่ 10-12 มกราคมไหม', JAN], ['10 ถึง 12 ม.ค. 2570', JAN], ['วันที่ 10 ม.ค. ถึง 12 ม.ค.', JAN], ['๑๐-๑๒ มกราคม', JAN], ['10 มกราคม 2 คืน', JAN], ['พรุ่งนี้ 2 คืน', '2026-12-24 2026-12-26'],
		['1월 10일부터 12일까지', JAN], ['1월 10~12일 가능한가요?', JAN], ['1월 30일부터 2월 2일까지', '2027-01-30 2027-02-02'], ['1월 10일부터 2박', JAN],
		['1月10日到12日', JAN], ['1月10日から12日まで', JAN], ['10-12 janvier', JAN], ['10. bis 12. Januar', JAN], ['del 10 al 12 de enero', JAN], ['10-12 gennaio', JAN], ['10-12 января', JAN],
		['Free 10-12 January for 2 nights?', JAN], ['3 days, 10-12 January', JAN], ['3 วัน 2 คืน วันที่ 10 ม.ค.', JAN],
		['20-22/12', '2027-12-20 2027-12-22'], ['24-26/12', '2026-12-24 2026-12-26'],
	])('reads %s', (message, expected) => expect(read(message)).toBe(expected));

	it.each([
		'How much is Pool Villa?', '10/1 - 12/1', '10-12/1', '10-12 January or 15-17 January', 'around New Year', 'next weekend', 'January', '10 January', '2 nights', 'for 2-4 guests', '12-10 January 2027', '2025-01-10 to 2025-01-12',
		'31 February to 2 March', '30-32 January', 'massage at 10-12', '10-12 January, 3 nights or the 14th', 'villas 2-4', '10 January to 12 June', 'my number is 081-234-5678', 'What time is check-out on 12 January?', '10 พยาบาล',
		// The day named is the last one, or not surely the first.
		'any villa for 3 nights, leaving 10 January?', 'check out 10 January, 3 nights', '2 คืน เช็คเอาท์ 10 มกราคม', 'before 10 January for 2 nights', '2 nights until 12 January', 'jusqu’au 10 janvier, 3 nuits',
		// A shorter stay somewhere inside the range.
		'Which villas are free between 10 and 15 January for 2 nights?', '3 days between 10 and 20 January', '1月2日から3日間', '1월 2일부터 5일간',
	])('leaves %s to the concierge', message => expect(read(message)).toBeNull());
});
