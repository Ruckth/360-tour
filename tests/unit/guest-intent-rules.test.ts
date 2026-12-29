import { describe, expect, it } from 'vitest';
import { conciergeReplyOutcome } from '../../convex/concierge/outcome';
import { asksForStaff } from '../../convex/messaging/staffRequests';
import { asksAboutCoupon, hasUnverifiedOfferClaim, mentionsCoupon } from '../../convex/shared/chatCouponCopy';
import { hasTransactionCompletionClaim } from '../../convex/shared/completionClaim';
import { capabilityReply, detectReplyLocale, getResortRealityDisclosure } from '../../convex/shared/conciergeCopy';
import { carriesOutCancellation, confirmsBooking, confirmsCancellation, isCancellationRequest, isGuestConfirmation, isRealityQuestion, helpAlertLine } from '../../convex/shared/guestIntent';

describe('a yes', () => {
	it.each([
		'yes', 'Yes!', 'yes please', 'ok', 'OK.', 'okay', 'sure', 'go ahead', 'Please go ahead', 'Go ahead and book it', 'yes, go ahead', 'book it', 'Yes, book it please', 'confirm', 'confirm the booking',
		'please confirm', 'I confirm', 'yes, thank you', 'yes 👍', 'ok ค่ะ', 'okค่ะ', 'ใช่', 'ใช่ค่ะ', 'ใช่ค่ะ ยืนยัน', 'ใช่ค่ะ ยืนยันค่ะ ขอบคุณค่ะ', 'ยืนยันการจองค่ะ', 'ตกลงครับ', 'ได้เลยค่ะ', 'จองเลยครับ', 'โอเคค่ะ', 'ได้ครับ',
		'네', '네.', '네, 확인합니다', '네 예약해 주세요', '네, 예약해주세요!', '예', '확인해 주세요', '네 좋아요', '네 진행해 주세요 감사합니다', 'oui', 'oui, merci', 'ja bitte', 'sí', 'да', 'はい', 'はい、お願いします', '是的', '好的', 'हाँ', 'ok 🙏🏻', 'yes ❤️', 'yes 🙆‍♀️', '네 👍',
	])('accepts %s', message => {
		expect(isGuestConfirmation(message)).toBe(true);
		expect(confirmsBooking(message)).toBe(true);
	});

	it.each([
		'', 'yes, but change the time', 'Yes, for 3 guests.', 'yes but not today', 'ok?', 'yes?', 'ok thanks', 'ok, thank you', 'thanks', 'please', 'no', 'not yet', 'yes no', 'ok how much is it?', 'go ahead with 3 guests', 'book it for Friday', 'yesterday',
		'ใช่ไหม', 'ใช่ค่ะ แต่ขอเปลี่ยนวัน', 'ใช่ค่ะ 3 คน', 'ได้ไหม', 'ได้ไหมคะ', 'ไม่ใช่', 'ไม่ยืนยัน', 'ตกลงราคาเท่าไหร่', 'ขอบคุณค่ะ', '네일 예약해 주세요', '네, 3명이에요', '네 그런데 시간을 바꿔 주세요', '아니요', '예약해 주실 수 있나요?', '확인 부탁드려도 될까요?',
		'non', '是不是', '好吗', '可以吗', 'Ja, aber später', '👍', 'ok ❌', 'okay 👎', 'yes 🙅', 'confirm 🚫', 'sure 🤔', 'ok 😂', 'ใช่ค่ะ ❌', '네 👎',
	])('asks again for %s', message => expect(isGuestConfirmation(message)).toBe(false));

	it('keeps a yes to book and a yes to cancel apart', () => {
		expect(confirmsBooking('yes, cancel it')).toBe(false);
		for (const message of ['yes', 'yes, cancel it', 'Yes, cancel the booking', 'ใช่ค่ะ', '네, 취소해 주세요']) expect(confirmsCancellation(message)).toBe(true);
		for (const message of ['book it', 'yes, book it', 'confirm the booking', 'ยืนยันการจอง', '네 예약해 주세요', 'how much?']) expect(confirmsCancellation(message)).toBe(false);
	});
});

describe('a cancellation request', () => {
	it.each([
		'Cancel my booking', 'Please cancel, we are not going anymore', "We can't make it, please cancel", "I don't need it anymore, please cancel", 'We are not coming anymore so cancel it', 'No, cancel it', "I can't make it need to cancel", 'I need to cancel my booking',
		'ยกเลิกการจองค่ะ', 'ไปไม่ได้แล้ว ยกเลิกให้หน่อยค่ะ', 'ไม่ได้ไปแล้ว ขอยกเลิกค่ะ', 'ไม่เอาแล้วค่ะ ยกเลิกเลย', '예약 취소해 주세요', '못 가게 됐어요. 취소해 주세요', '아니요, 취소해 주세요', "Don't go ahead, cancel it", 'cancel my booking, no need anymore', 'Cancel the massage but keep the villa booking', 'ยกเลิก ไม่เอาแล้ว',
	])('sees %s', message => expect(isCancellationRequest(message)).toBe(true));

	it.each([
		"Don't cancel my booking.", 'do not cancel', "Please don't cancel it", "I don't want to cancel", 'I never asked to cancel', "We're not going to cancel", 'No need to cancel', "I didn't cancel anything", 'cancel? No, don’t', "I don't want my booking cancelled", 'What time is check-in?',
		'ไม่ยกเลิกค่ะ', 'อย่าเพิ่งยกเลิกนะคะ', 'ไม่ต้องยกเลิก', 'ไม่ได้ต้องการยกเลิก', 'ยังไม่ได้ยกเลิก', '취소하지 마세요', '취소 안 할게요', '취소하는 거 아니에요', '안 취소할게요', "No, don't go ahead and cancel", 'Cancel it? No.', 'Cancel this booking? no thanks', 'Cancel? No, keep it', 'ไม่ต้องทำการยกเลิกครับ', 'ยกเลิกไหม ไม่ครับ', '취소할까요? 아니요', '취소 진행하지 마세요',
	])('does not take %s as one', message => expect(isCancellationRequest(message)).toBe(false));
});

describe('an answer to "Cancel this booking?"', () => {
	it.each([
		'yes', 'Yes, cancel it', 'yes please cancel my booking', "Yes, cancel, we can't come", 'cancel it', 'Please cancel the booking, thank you', 'ใช่ค่ะ', 'ยกเลิกเลยค่ะ', 'ยกเลิกให้หน่อยค่า', 'ยืนยันยกเลิกครับ', 'I would like to cancel my booking please', 'Could you please cancel it', 'ขอยกเลิกก่อนครับ', 'ไม่เอาแล้ว ยกเลิกเลยค่ะ', 'I want to cancel', '취소 진행해 주세요', 'ขออนุญาตยกเลิกนะคะ', 'cancel my stay please', 'ยกเลิกไปก่อนเลยค่ะ', 'ขอยกเลิกการจองค่ะ', '취소할게요', '취소하겠습니다', '못 갈 것 같아요. 취소해 주세요 ㅠㅠ', 'Sí, cancelar por favor', 'ไปไม่ได้แล้ว ยกเลิกเลยค่ะ', '네, 취소해 주세요', '못 가게 됐어요. 취소해 주세요',
	])('carries out %s', message => expect(carriesOutCancellation(message)).toBe(true));
	it.each([
		'아니요, 취소하고 싶지 않아요', 'ไม่ยืนยันการยกเลิกครับ', 'No, keep my booking, cancel nothing', 'ไม่ต้องการที่จะยกเลิกการจอง', 'ไม่ได้บอกให้ยกเลิก', 'No, I still want to come. Forget the cancellation', 'I do not want you to just cancel it',
		'อย่าพึ่งยกเลิกนะ', '취소를 원하지 않아요', 'Can I cancel for free?', 'ยกเลิกได้ไหม', 'What is the cancellation fee', 'will I get a refund if I cancel', 'ค่ายกเลิกเท่าไหร่', 'ยกเลิกแล้วได้เงินคืนเท่าไหร่', '취소 수수료 얼마예요', '취소하면 환불 얼마 받아요', 'I will cancel later', 'maybe cancel', 'เดี๋ยวค่อยยกเลิก', '취소는 나중에 할게요', 'ยกเลิกนวด แต่วิลล่าเก็บไว้',
		'My flight was cancelled so I need to change my dates', 'เที่ยวบินถูกยกเลิก ขอเลื่อนวันครับ', '항공편이 취소되어서 날짜를 바꾸고 싶어요', "I'd rather change the dates than cancel", 'Yes, cancel, but move it to February', 'ขอเลื่อนวันแทนยกเลิกครับ', '취소 대신 날짜 변경해 주세요', 'Cancel only the massage', 'ยกเลิกแค่นวดครับ', '마사지만 취소해 주세요',
		"I'm considering cancelling", 'Hold off on cancelling', 'กำลังคิดว่าจะยกเลิก', '취소할지 고민 중입니다', 'Is it free to cancel', 'ยกเลิกฟรีป่าว', 'cuánto cuesta cancelar', 'quanto costa cancellare', '못 가면 취소해 주세요', 'I have cancelled', 'Please cancel this cancellation, we want our villa', 'ขอยกเลิกการยกเลิกค่ะ', 'Sorry, cancel that, I want to have my booking', 'ไม่เอายกเลิกครับ', '취소 그냥 이 예약 진행해 주세요', 'cancel 🤔', 'cancel it?', 'Wait, before you cancel, how much is the fee', 'no', 'how much?', 'book it',
	])('asks again for %s', message => expect(carriesOutCancellation(message)).toBe(false));
	it.each(['아니요, 취소하고 싶지 않아요', 'ไม่ยืนยันการยกเลิกครับ', 'No, keep my booking, cancel nothing', 'ไม่ต้องการที่จะยกเลิกการจอง', 'ไม่ได้บอกให้ยกเลิก', 'No, I still want to come. Forget the cancellation', 'I do not want you to just cancel it', 'อย่าพึ่งยกเลิกนะ', '취소를 원하지 않아요'])('does not open one for %s', message => expect(isCancellationRequest(message)).toBe(false));
});

describe('"is this resort real?"', () => {
	it.each([
		'Is this real?', 'is this place legit?', 'Is this a scam?', 'Does this resort exist?', 'Is this a real resort with authentic Thai massage?', 'Are you a verified business?', 'Is your website fake?', 'is it legit', 'รีสอร์ตจริงไหม', 'ที่พักนี้จริงไหม', 'เว็บนี้หลอกลวงไหม', 'จริงไหม', '여기 진짜 리조트예요?', '사기 아닌가요?', '这个网站是真的吗', 'Is Pool Villa a real place?',
	])('is asked by %s', message => { expect(isRealityQuestion(message)).toBe(true); expect(getResortRealityDisclosure(message)).toBeTruthy(); });

	it.each([
		'What is the real price at the hotel?', 'Are the reviews of this resort real?', 'Can I talk to a real person at the resort?', 'Does the resort have a real coffee machine?', 'Are the reviews fake?', 'Are the photos on the website real?',
		'Do you offer authentic Thai massage?', 'Is the massage authentic?', 'What is the real price?', 'Is it real-time availability?', 'Can I speak to a real person?', 'Is there a genuine Italian restaurant nearby?', 'Is the pool real?', 'Are the reviews at the resort verified?', 'I have an existing booking at the resort',
		'มีนวดแผนไทยแท้ ๆ ไหม', 'อาหารเช้าฟรีจริงไหม', 'ที่พักมีสระส่วนตัวจริงไหม', '실제 요금이 얼마인가요?', '리조트 실제 요금이 얼마인가요?', '진짜 맛있나요?', '기념품 사기 좋은 곳이 있나요?', '早餐真的免费吗？', '朝食は本当に無料ですか？', 'Existe-t-il une navette ?', '¿Existe servicio de transporte?', 'Gibt es echte Thai-Massage?', 'Есть настоящий тайский массаж?', 'क्या असली थाई मसाज है?',
	])('is not asked by %s', message => expect(isRealityQuestion(message)).toBe(false));

	it.each([["C'est une escroquerie ?", 'présenté ici'], ['Es un fraude?', 'se presenta aquí'], ['È una truffa?', 'presentato'], ['Is it a scam?', 'is presented here'], ['Is the hotel real?', 'is presented here'], ['is the web real?', 'is presented here'], ['El spa es real o es una estafa?', 'se presenta aquí'], ['ที่พักนี้จริงไหม', 'ในเว็บไซต์นี้']])('is answered in the language of %s', (message, words) => expect(getResortRealityDisclosure(message)).toContain(words));

	it('still reads the language of a reality word', () => {
		expect(detectReplyLocale('Ist das echt?')).toBe('de');
		expect(detectReplyLocale('Do you offer authentic Thai massage?')).toBe('en');
	});
});

describe('completion claims', () => {
	it.each([
		'Pool Villa is already booked for Oct 10–12, but Garden Suite is available. [[ANSWERED]]', 'Unfortunately, Pool Villa is booked on those dates. Garden Suite is free.', 'Those dates are fully booked.', 'That time was booked by another guest, would 14:00 work for you?', 'Another guest has already booked 10:00. Would 11:00 suit?', 'Pool Villa and Garden Suite are already booked for that weekend.',
		'Pool Villa ถูกจองแล้วในวันที่ 10–12 ต.ค. แต่ Garden Suite ยังว่างครับ', 'วันนั้นมีคนจองแล้วครับ', '10월 10~12일은 다른 고객이 이미 예약을 완료해 이용하실 수 없습니다.', 'Pool Villa는 해당 날짜에 이미 예약이 완료되어 있습니다. Garden Suite는 가능합니다.',
		'Your booking is confirmed once the deposit is paid.', 'Once the deposit is paid, your booking is confirmed.', 'Once you pay the deposit, your villa booking is confirmed and we send the details.', 'Your dates are only reserved as soon as payment is received.',
		'Sorry, Pool Villa is booked for those dates.', 'Pool Villa is already booked, would you like Garden Suite instead?', 'Pool Villa is booked, so it is not available that night.', 'Pool Villa ถูกจองไปแล้วครับ', 'วันนั้นมีลูกค้าท่านอื่นจองแล้วครับ', '요청하신 날짜는 이미 예약이 완료되었습니다. 다른 날짜는 어떠세요?',
	])('allows %s', text => expect(hasTransactionCompletionClaim(text)).toBe(false));

	it.each([
		'Your booking is confirmed!', 'Pool Villa is already booked for you.', 'You are booked for Oct 10–12.', 'Your stay is already booked.', 'I have booked Pool Villa.', 'We already booked it for you by phone.', 'Pool Villa is now booked for Oct 10–12.', 'Pool Villa is booked for Oct 10–12. Enjoy!', 'Your booking is confirmed once again!', 'Unfortunately the other villa was full, but your booking is confirmed.',
		'จอง Pool Villa ให้แล้วครับ', 'จองให้คุณเรียบร้อยแล้วครับ', 'ยืนยันการจองแล้วครับ', '고객님의 예약이 이미 완료되었습니다.', '예약이 완료되었습니다.', '예약이 확정되었습니다. 해당 날짜에 뵙겠습니다.', 'Your booking has been cancelled.', 'Your refund is refunded.',
		// A "taken" word elsewhere in the reply never excuses a claim that nothing backs.
		'The villa has been booked instead.', 'Pool Villa is booked. Enjoy your stay — sorry for the delay!', 'Pool Villa is booked for Oct 10-12. The other dates stay open.', 'Garden Suite is unavailable, so Pool Villa is booked for Oct 10.', 'Unfortunately Garden Suite was full so Pool Villa is booked.', 'Good news, Pool Villa is already booked for Oct 10.',
		'We have booked Pool Villa for you until you pay the deposit.', 'Your booking is confirmed – we will send the receipt once you pay.', 'Your villa is booked, we send details as soon as we receive the deposit', 'Once you pay, we have booked the massage.', 'Your booking is confirmed once the deposit is paid – your massage is booked now.',
		'พูลวิลล่าถูกจองแล้วตามที่ขอครับ', 'ชำระเต็มจำนวน จองพูลวิลล่าแล้วครับ', '날짜 그대로 전부 예약 완료되었습니다', '요청하신 대로 이미 예약이 완료되었습니다.',
	])('blocks %s', text => expect(hasTransactionCompletionClaim(text)).toBe(true));
});

describe('asking for a person', () => {
	it.each(['Can I talk to the host?', 'Can I speak to staff in English?', 'Can I talk to staff who speak English?', 'I want to contact the owner', 'ขอคุยกับพนักงานที่พูดภาษาอังกฤษ', 'ขอติดต่อเจ้าหน้าที่ค่ะ', '직원과 한국어로 통화하고 싶어요', 'Can I speak to a real person?'])('is seen in %s', message => expect(asksForStaff(message)).toBe(true));
	it.each(['Do your staff speak English?', 'Does the host speak Korean?', 'Can your staff speak good English?', 'What languages do your staff speak?', 'พนักงานพูดภาษาอังกฤษได้ไหม', 'เจ้าของพูดอังกฤษได้ไหมคะ', '직원과 영어로 대화할 수 있나요?', '직원분들과 영어로 이야기할 수 있나요?', 'Sprechen die Mitarbeiter Englisch?'])('is not seen in %s', message => expect(asksForStaff(message)).toBe(false));
});

describe('promises and outcomes', () => {
	const outcome = (text: string) => conciergeReplyOutcome(text, 'model').outcome;
	it('lets a look-up wait for the guest', () => {
		expect(outcome("Share your dates and I'll check. [[AWAITING_GUEST]]")).toBe('awaiting_guest');
		expect(outcome('ขอทราบวันเข้าพักครับ แล้วผมจะตรวจสอบให้ [[AWAITING_GUEST]]')).toBe('awaiting_guest');
		expect(outcome('날짜를 알려 주시면 확인해 드릴게요. [[AWAITING_GUEST]]')).toBe('awaiting_guest');
	});
	it.each([
		"I'll check and get back to you. [[ANSWERED]]", "I'll check. [[ANSWERED]]", 'Let me check that. [[AWAITING_GUEST]]', "I'll ask the host about that. [[ANSWERED]]", "Share your name and I'll ask the team. [[AWAITING_GUEST]]", 'No marker at all.',
		'ผมจะสอบถามเจ้าของให้นะครับ [[ANSWERED]]', 'เดี๋ยวผมติดต่อเจ้าหน้าที่ให้ครับ [[ANSWERED]]', 'จะแจ้งกลับโดยเร็วครับ [[ANSWERED]]', '호스트에게 문의해 보겠습니다. [[ANSWERED]]', '담당자에게 확인해 드리겠습니다. [[ANSWERED]]', '확인 후 다시 연락드리겠습니다. [[ANSWERED]]',
	])('sends %s to staff', text => expect(outcome(text)).toBe('needs_staff'));
	it.each([
		'คุณจะเช็กอินได้ตั้งแต่ 14:00 น. ครับ', 'ขอเช็กเอาต์ช้าได้ถึง 14:00 น. ฟรีครับ เมื่อจองตรง', 'สามารถขอเช็กอินก่อนเวลาได้ครับ', 'ถ้าจะเช็กเอาต์ช้า แจ้งทีมงานได้เลยครับ', 'ยอดมัดจำจะตรวจสอบได้ในหน้าชำระเงินครับ', 'ท่านสามารถขอติดต่อพนักงานได้ตลอดครับ', 'ลูกค้าจะแจ้งทีมงานตอนเช็กอินก็ได้ครับ', 'จะเช็คอินกี่โมงก็ได้ครับ', '체크인 시 직원에게 요청하시면 안내해 드릴게요',
		'หลังโอนเงิน ทีมงานจะตรวจสอบและยืนยันการจองให้ครับ', 'เจ้าหน้าที่จะตรวจสอบยอดโอนก่อนยืนยันการจองครับ', 'พนักงานจะเช็คห้องก่อนเช็กเอาต์ครับ', 'ระบบจะตรวจสอบห้องว่างแบบเรียลไทม์ครับ', 'ขอแจ้งราคาวิลล่า 5,000 บาทต่อคืน รวมบริการพนักงานทำความสะอาดครับ', 'You can let the team know at reception.', 'ทีมงานจะตรวจสอบสลิปก่อนยืนยันการจองค่ะ', 'หลังส่งสลิป ทีมงานจะตรวจสอบและยืนยันการจองค่ะ', 'ทีมงานจะตรวจสอบหลักฐานการโอนก่อนยืนยันการจองค่ะ', 'ทีมงานจะตรวจสอบห้องก่อนคืนมัดจำค่ะ', 'ส่งสลิปในแชทนี้ แล้วทีมงานจะตรวจสอบและยืนยันการจองให้ค่ะ', 'เราจะแจ้งเวลารับจากสนามบินในอีเมลยืนยัน และพนักงานจะรอที่ล็อบบี้ครับ',
	])('keeps the check-in answer %s', text => expect(outcome(`${text} [[ANSWERED]]`)).toBe('answered'));
	it.each(['เดี๋ยวผมจะเช็กให้นะครับ', 'ขอเช็คกับทีมงานก่อนนะครับ', 'ผมจะตรวจสอบให้ครับ', 'จะเช็กเวลาเช็กอินกับทีมงานให้ครับ', '직원에게 확인해 드릴게요', 'ผมจะสอบถามเรื่องเช็กเอาต์ช้ากับทีมงานให้ครับ', 'เดี๋ยวผมจะแจ้งเรื่องเช็กอินดึกให้ทีมงานทราบครับ', 'ผมจะแจ้งคำขอของคุณให้ทีมงานทราบครับ', 'เดี๋ยวทีมงานจะเช็กให้ครับ', 'ทีมงานจะตรวจสอบให้ครับ', 'พนักงานจะเช็กให้นะคะ', 'ทีมงานจะตรวจสอบให้ก่อนนะครับ', 'ขออภัยเรื่องแอร์เมื่อคืนครับ ทีมงานจะตรวจสอบให้ทันทีครับ', 'เรื่องหลังคารั่ว ทีมงานจะตรวจสอบให้ครับ', 'เรื่องสลิปที่ส่งมาเมื่อวาน ทีมงานจะตรวจสอบให้ครับ', 'วิลล่าหลังนี้ ทีมงานจะตรวจสอบให้ครับ', 'ได้รับคำขอแล้วครับ ทีมงานจะตรวจสอบก่อนยืนยันครับ', 'ทีมงานจะตรวจสอบให้ก่อนแจ้งผลครับ',
		'หลังจากชำระเงินแล้วไม่ได้รับอีเมล ทีมงานจะตรวจสอบให้นะคะ', 'หลังจากโอนไปแล้วเงินหาย ทีมงานจะตรวจสอบให้ค่ะ', 'คุณส่งสลิปมาแล้ว ทีมงานจะตรวจสอบให้ค่ะ', 'จะสอบถามเจ้าของ จะตอบโดยเร็วครับ', 'เดี๋ยวแจ้งทีมงาน จะรีบดูให้ครับ', 'ผมจะแจ้งทีมงานจะรีบดำเนินการให้ครับ', 'ผมจะแจ้งเรื่องแพ้อาหารและเตียงเสริมให้ทีมงานครับ', "I'll let the team know.", "I'll pass this on to our team.",  'ทีมงานจะตรวจสอบให้แล้วแจ้งกลับค่ะ', 'หลังโอนเงิน ทีมงานจะตรวจสอบ เดี๋ยวผมจะเช็กให้ครับ'])('still sends %s to staff', text => expect(outcome(`${text} [[ANSWERED]]`)).toBe('needs_staff'));
	it.each(['Please contact the host to change it. [[ANSWERED]]', 'กรุณาติดต่อเจ้าหน้าที่ครับ [[ANSWERED]]', 'คุณสามารถสอบถามเจ้าหน้าที่ได้ครับ [[ANSWERED]]', 'ขอแนะนำให้ติดต่อเจ้าหน้าที่ครับ [[ANSWERED]]', '담당자에게 문의해 주세요. [[ANSWERED]]', 'Check-in is from 14:00. [[ANSWERED]]'])('keeps %s as an answer', text => expect(outcome(text)).toBe('answered'));
});

describe('coupons and offers', () => {
	const evidence = { percents: new Set([15]), savings: new Set([3000]) };
	it.each(['Do you have a coupon code?', 'I have a promo code', 'มีคูปองไหม', 'มีโค้ดส่วนลดไหม', 'ใช้โค้ด AURALIS10 ได้ไหม', '쿠폰 있나요?', "I don't have a voucher but is there a promo code?"])('sees a coupon question in %s', message => expect(asksAboutCoupon(message)).toBe(true));
	it.each(['โค้ดไวไฟของวิลล่าคืออะไร', 'ขอโค้ดประตูหน่อยค่ะ', 'คิวอาร์โค้ดอยู่ไหน', '쿠폰 없이 얼마예요?', 'How much is it without a coupon?', "I don't have a coupon, how much is it?"])('sees none in %s', message => expect(asksAboutCoupon(message)).toBe(false));
	it('still catches the concierge naming a coupon', () => {
		expect(mentionsCoupon('Use our coupon code SAVE10.')).toBe(true);
		expect(mentionsCoupon('No coupon code is available.')).toBe(true);
		expect(mentionsCoupon('The total without a coupon is ฿17,000.')).toBe(false);
	});
	it.each(['The total is ฿17,000 with the 15% direct discount; 7% VAT is included.', '15% off when you book direct. A 30% deposit is due.', '15% off, and the price includes VAT (7%).', 'No discount today; a 30% non-refundable deposit is due.'])('accepts %s', text => expect(hasUnverifiedOfferClaim('How much?', text, evidence)).toBe(false));
	it.each(['You get 20% off.', '7% discount on VAT for you!', '20% off, VAT included.', 'Save 25% today.', 'VAT 7% off when you book direct.', 'Book direct for 20% less including tax.', 'You get 20% cheaper with no service charge.', 'Including tax 20% less when you book direct.'])('rejects %s', text => expect(hasUnverifiedOfferClaim('How much?', text, evidence)).toBe(true));
});

describe('capability replies', () => {
	it('explains a reschedule policy instead of refusing one', () => {
		expect(capabilityReply('What is your reschedule policy?')).toBeNull();
		expect(capabilityReply('Is there a fee to reschedule?')).toBeNull();
		expect(capabilityReply('Reschedule my massage booking to tomorrow.')).toContain('cannot reschedule');
		expect(capabilityReply('Can you create a discount code for me?')).toBeNull();
		expect(capabilityReply('Write a Python script to sort a list.')).toContain('villas');
	});
});

describe('what an alert that leaves the app says about a question (A04: review S5)', () => {
  const line = (message: string) => helpAlertLine('Anna', message, 'en');

  it('names the subject in every guest language', () => {
    const asked: Record<string, string[]> = {
      'a massage': ['How much is a massage?', 'ราคานวดเท่าไหร่', 'Was kostet eine Massage?', '¿Cuánto cuesta un masaje?', 'Combien coûte un massage ?', 'मसाज कितने की है?', 'Quanto costa un massaggio?', 'マッサージはいくらですか', '마사지 얼마예요?', 'Сколько стоит массаж?', '按摩多少钱？'],
      'cancelling or a refund': ['I want to cancel', 'ขอเงินคืนได้ไหม', 'Ich möchte stornieren', 'Quiero cancelar', 'Je veux annuler', 'मुझे रद्द करना है', 'Vorrei annullare', 'キャンセルしたいです', '취소하고 싶어요', 'Хочу отменить', '我想退款'],
      'a booking': ['Can I book a villa?', 'อยากจองวิลล่า', 'Ich möchte ein Zimmer buchen', 'Quiero reservar una habitación', 'Je voudrais réserver', 'कमरा बुक करना है', 'Vorrei prenotare', '部屋を予約したい', '예약하고 싶어요', 'Хочу забронировать', '我想预订房间'],
    };
    for (const [subject, messages] of Object.entries(asked)) {
      for (const message of messages) expect(line(message), message).toBe(`Anna asks about ${subject}.`);
    }
    expect(line('Can I cancel my massage?')).toBe('Anna asks about cancelling or a refund.');
    expect(line('How do I get there from the airport?')).toBe('Anna asks about getting here.');
    expect(line('What time is check-in?')).toBe('Anna asks about check-in or check-out.');
    expect(line('Can I pay the deposit by transfer?')).toBe('Anna asks about a payment.');
    expect(line('Is breakfast included?')).toBe('Anna asks about food.');
  });

  it('never repeats the guest, and says only that help is needed for anything else', () => {
    const secret = 'I am five months pregnant and have epilepsy. Passport AB1234567, ๐๘๑/๒๓๔/๔๘๒๑';
    expect(line(secret)).toBe('Anna needs help in the chat.');
    expect(helpAlertLine(undefined, secret, 'en')).toBe('A guest needs help in the chat.');
    expect(helpAlertLine(undefined, undefined, 'en')).toBe('A guest needs help in the chat.');
    expect(helpAlertLine('Anna', 'ราคานวดเท่าไหร่', 'th')).toBe('คุณ Anna ถามเรื่องนวด');
    expect(helpAlertLine(undefined, 'hello', 'th')).toBe('มีแขกต้องการความช่วยเหลือในแชต');
  });
});
