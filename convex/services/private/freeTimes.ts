import type { Doc } from '../../_generated/dataModel';
import { formatMoney, fill, stayDate } from '../../bookings/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { ServiceOption } from '../../shared/serviceOptions';
import { resortTime24, resortTodayIso } from '../../shared/time';
import { FREE_TIMES_COPY } from './freeTimesCopy';

/** The words for the reply box: what it is, what it costs all of them, and these times. No name, no therapist, nothing about other guests. */
export function freeTimesText(locale: MessageLanguage, { service, option, people, starts }: { service: Pick<Doc<'services'>, 'name' | 'currency'>; option: ServiceOption; people: number; starts: readonly number[] }): string {
	const copy = FREE_TIMES_COPY[locale], price = (amount: number) => formatMoney(amount * people, service.currency);
	return fill(people > 1 ? copy.more : copy.one, {
		// "Foot massage 45 min" says it already.
		massage: new RegExp(`(^|\\D)${option.durationMin}(\\D|$)`).test(service.name) ? service.name : fill(copy.massage, { name: service.name, minutes: String(option.durationMin) }),
		count: String(people),
		price: option.rangedPrice ? `${price(option.rangedPrice.minimum)}–${price(option.rangedPrice.maximum)}` : price(option.price),
		times: starts.map(start => `• ${stayDate(resortTodayIso(start), locale)} · ${resortTime24(start)}`).join('\n'),
	});
}
