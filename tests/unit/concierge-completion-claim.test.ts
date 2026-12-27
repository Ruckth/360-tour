import { describe, expect, it } from 'vitest';
import { hasTransactionCompletionClaim } from '../../convex/shared/completionClaim';
import { FALSE_CLAIMS, FALSE_CLAIMS_ELSEWHERE, ORDINARY_ELSEWHERE, ORDINARY_TIMES, TAKEN_ELSEWHERE } from './claim-sentences';

describe('hasTransactionCompletionClaim', () => {
	it.each([
		'Your booking is confirmed!',
		'Booked!',
		'Your booking has been confirmed.',
		'I booked Pool Villa for you.',
		'Great news, your appointment has been rescheduled.',
		'Reservation created for 21–23 December.',
		'Nothing to pay today, your booking is confirmed.',
		'No problem — your booking is confirmed.',
		'Your stay is not just available, it has been booked.',
		'ยืนยันการจองแล้วครับ',
		'예약이 완료되었습니다.',
		'No booking has been confirmed except yours.',
		'It is false that nothing has been booked.',
		'Nothing other than your villa has been booked.',
		"You're all booked!",
		'Your payment has been received.',
		'Payment received, thank you!',
		'Refund issued.',
		'You have not received the email yet, Pool Villa is already booked for 10-12 Feb.',
		'If you have not received an email, Pool Villa is already booked for Oct 10-12.',
		'As you have not received it, the villa has already been booked.',
		...FALSE_CLAIMS,
		...FALSE_CLAIMS_ELSEWHERE,
		...TAKEN_ELSEWHERE,
	])('flags a completion claim: %s', text => {
		expect(hasTransactionCompletionClaim(text)).toBe(true);
	});

	it.each([
		'Yes—Pool Villa is available for 21–23 December 2026. The direct-booking total is ฿14,450.\n\nNothing has been booked. If you decide to proceed, use the booking card below the chat. [[ANSWERED]]',
		'Yes, Thai Massage is available on January 18, 2027, at 14:00 resort time. Nothing was booked. [[ANSWERED]]',
		'Both villas sleep four. Availability wasn’t checked, and nothing was booked. [[ANSWERED]]',
		'Nothing has been booked or confirmed yet.',
		'No booking has been made.',
		'Your booking has not been confirmed yet.',
		"The appointment hasn't been booked.",
		'I have not booked anything.',
		'The reservation was never confirmed.',
		'Reply yes to confirm the booking.',
		'날짜가 없어 예약은 진행하지 않았습니다.',
		'ยังไม่ได้จองให้นะครับ',
		'No payment has been received yet.',
		'We will confirm your booking as soon as your payment has been received.',
		'A refund is issued within 7 days if you cancel.',
		'Those dates are all booked.',
		'예약 가능한 날짜를 확인했습니다',
		...ORDINARY_TIMES,
		...ORDINARY_ELSEWHERE,
	])('allows an honest negative or guidance: %s', text => {
		expect(hasTransactionCompletionClaim(text)).toBe(false);
	});
});
