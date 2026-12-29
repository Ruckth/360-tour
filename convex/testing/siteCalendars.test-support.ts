/** Calendars written the way the big booking sites write them. Every name, id and link is invented. */
const compact = (date: string) => date.replaceAll('-', '');
const file = (prodid: string, events: string[][], head: string[] = []) =>
	['BEGIN:VCALENDAR', `PRODID:${prodid}`, 'CALSCALE:GREGORIAN', 'VERSION:2.0', ...head, ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const nights = (start: string, end: string) => [`DTSTART;VALUE=DATE:${compact(start)}`, `DTEND;VALUE=DATE:${compact(end)}`];

/** Airbnb: "Reserved" with a folded description that holds the reservation's address, and "Airbnb (Not available)". */
export const airbnbReserved = (start: string, end: string, code = 'HMTEST0001') => event(
	...nights(start, end), 'SUMMARY:Reserved', `UID:${code.toLowerCase()}-0a1b2c3d@airbnb.com`,
	`DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de`, ` tails/${code}\\nPhone Number (Last 4 Digits): 0000`);
export const airbnbClosed = (start: string, end: string, id = 'closed1') => event(...nights(start, end), 'SUMMARY:Airbnb (Not available)', `UID:${id}@airbnb.com`);
export const airbnb = (...events: string[][]) => file('-//Airbnb Inc//Hosting Calendar 1.0//EN', events);

/** Booking.com: every closed range looks the same, with a new id each time. */
export const bookingClosed = (start: string, end: string, id = `${start}-${end}`) => event(...nights(start, end), `UID:${id}@booking.com`, 'SUMMARY:CLOSED - Not available');
export const bookingCom = (...events: string[][]) => file('-//admin.booking.com//NONSGML v1.0//EN', events);

/** A site that writes times with a zone and names the guest. */
export const zoned = (...events: string[][]) => file('-//Rental Site//Calendar//EN', events, [
	'BEGIN:VTIMEZONE', 'TZID:Asia/Bangkok', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0700', 'TZOFFSETTO:+0700', 'END:STANDARD', 'END:VTIMEZONE']);
export const zonedStay = (start: string, end: string, guest: string, id = guest.toLowerCase()) => event(
	`DTSTART;TZID=Asia/Bangkok:${compact(start)}T150000`, `DTEND;TZID=Asia/Bangkok:${compact(end)}T110000`, `UID:${id}@rental.example`, `SUMMARY:Reserved - ${guest}`);
/** Any event, line by line. */
export const odd = (...lines: string[]) => event(...lines);
