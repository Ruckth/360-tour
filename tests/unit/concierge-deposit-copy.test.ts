import { describe, expect, it } from 'vitest';
import { committedReply, proposalReply } from '../../convex/shared/conciergeCopy';

const ranged = {
	pricingMode: 'range', service: 'Aroma Massage', date: '2027-01-18', time: '10:00', staff: 'Mali', durationMin: 60, currency: 'THB',
	minimum: 900, maximum: 1200, deposit: 300, dueNow: 300, conditions: 'Depends on the oil you choose.', cancellationPolicy: 'Deposit is not refunded within 24 hours.',
};
const pending = { ...ranged, status: 'pending_deposit', confirmationCode: 'SVC-1', paymentUrl: 'https://example.com/booking/pay?appointmentId=a&token=t' };
const fixed = { service: 'Thai Massage', date: '2027-01-18', time: '12:00', staff: 'Mali', durationMin: 60, currency: 'THB', price: 800, confirmationCode: 'SVC-2' };

describe('service deposit wording', () => {
	it.each([
		['yes', 'held, not secured yet', '30 minutes', 'Deposit due now: ฿300', 'resort'],
		['ใช่ครับ', 'ยังไม่ยืนยันจนกว่าจะชำระมัดจำ', '30 นาที', 'มัดจำที่ต้องชำระตอนนี้: ฿300', 'รีสอร์ต'],
		['네', '보증금을 결제해야 확정됩니다', '30분', '지금 결제할 보증금: ฿300', '리조트'],
	])('says a ranged service waits for its deposit (%s)', (message, held, minutes, due, atResort) => {
		const reply = committedReply('confirm_service_booking', pending, message)!;
		for (const part of [held, minutes, due, 'SVC-1', '฿900–฿1,200', ranged.conditions, ranged.cancellationPolicy, pending.paymentUrl]) expect(reply).toContain(part);
		expect(reply).not.toContain(atResort);
	});

	it('says the deposit was received once it is paid, without a payment link', () => {
		const reply = committedReply('confirm_service_booking', { ...ranged, status: 'deposit_paid', confirmationCode: 'SVC-1', dueNow: 0 }, 'yes')!;
		expect(reply).toContain('Service booking confirmed; deposit received.');
		expect(reply).toContain('Deposit received: ฿300');
		expect(reply).not.toMatch(/https?:|within 30 minutes|due now/);
	});

	it('keeps fixed-price services as pay at the resort', () => {
		const reply = committedReply('confirm_service_booking', fixed, 'yes')!;
		expect(reply).toContain('Payment is at the resort.');
		expect(reply).toContain('฿800');
		expect(reply).not.toMatch(/deposit|range/i);
	});

	it('shows the range, deposit and terms before a ranged service is confirmed', () => {
		const reply = proposalReply('prepare_service_booking', { ...ranged, price: 900 }, 'Aroma at 10 please')!;
		for (const part of ['not confirmed yet', '฿900–฿1,200', 'Deposit due now: ฿300', ranged.conditions, ranged.cancellationPolicy, 'for 30 minutes', 'Reply yes']) expect(reply).toContain(part);
		const plain = proposalReply('prepare_service_booking', fixed, 'Thai massage at 12')!;
		expect(plain).toContain('฿800');
		expect(plain).not.toMatch(/deposit/i);
	});

	it('does not call a list confirmed while one of its deposits is due', () => {
		const items = [{ item: 1, ...pending }, { item: 2, ...fixed }];
		const reply = committedReply('confirm_service_booking', { items, total: 800, dueNow: 300, currency: 'THB' }, 'yes')!;
		expect(reply).toContain('held, not secured yet');
		expect(reply).toContain('within 30 minutes');
		expect(reply).toContain(pending.paymentUrl);
		expect(committedReply('confirm_service_booking', { items: [{ item: 1, ...fixed }], total: 800, currency: 'THB' }, 'yes')).toContain('Service bookings confirmed.');
		expect(proposalReply('prepare_service_booking', { items: [{ item: 1, ...ranged }], dueNow: 300, currency: 'THB' }, 'both please')).toContain(ranged.cancellationPolicy);
	});
});
