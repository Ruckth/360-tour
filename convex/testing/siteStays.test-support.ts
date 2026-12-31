import { convexTest } from 'convex-test';
import { vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { handleIcalExport } from '../bookings/model';
import schema from '../schema';
import { asTestOwner } from './staff.test-support';

const modules = import.meta.glob('../**/*.ts');
export const HOUR = 3_600_000;
export const later = (hours: number) => vi.setSystemTime(Date.now() + hours * HOUR);

/** One villa, and calendars of other sites that answer what the test writes in `calendars`. */
export async function setupSites() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'garden', name: 'Garden', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40,
		images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
	}));
	/** What each address answers now. */
	const calendars = new Map<string, string>();
	vi.stubGlobal('fetch', vi.fn(async (url: string) => calendars.has(url) ? new Response(calendars.get(url), { status: 200 }) : new Response('', { status: 503 })));
	const url = (site: string) => `https://${site.replace('_', '-')}.example.com/calendar.ics`;
	const connect = (site: 'airbnb' | 'booking_com' | 'agoda' | 'expedia', address = url(site)) =>
		admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: site, icalUrl: address });
	const read = (sourceId: Id<'icalSources'>) => admin.action(api.bookings.calendar.ical.syncSource, { sourceId });
	/** The half-hourly read of every calendar. */
	const readAll = () => t.action(internal.bookings.calendar.ical.syncAll, {});
	const nights = async (sourceId?: Id<'icalSources'>) => (await t.run(ctx => ctx.db.query('availability').collect()))
		.filter(row => row.icalSourceId && (!sourceId || row.icalSourceId === sourceId)).map(row => row.date).sort();
	const today = () => admin.query(api.bookings.calendar.siteStays.today, {});
	/** A site reads our link: `site` null is the link from before there was one for each. */
	const siteReads = async (site: string | null) => {
		const token = (await t.run(ctx => ctx.db.get(propertyId)))!.icalExportToken ?? await admin.mutation(api.bookings.calendar.ical.rotateExportToken, { propertyId });
		const response = await handleIcalExport({ runQuery: t.query as never, runMutation: t.mutation as never }, new Request(`https://own.example/ical/export?token=${token}${site ? `&for=${site}` : ''}`));
		const text = await response.text();
		return [...text.matchAll(/DTSTART;VALUE=DATE:(\d{8})\r\nDTEND;VALUE=DATE:(\d{8})/g)].map(match => `${match[1].slice(4)}-${match[2].slice(4)}`).sort();
	};
	const book = (checkIn: string, checkOut: string, confirmed = true) => admin.mutation(api.bookings.commands.createBooking.createBooking, {
		propertySlug: 'garden', guestName: 'Desk Guest', guestPhone: '66911111111', guests: 2, checkIn, checkOut, confirmed
	});
	return { t, admin, propertyId, calendars, url, connect, read, readAll, nights, today, siteReads, book };
}
