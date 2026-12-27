import { describe, expect, it } from 'vitest';
import { flightAnswer } from './flightAnswer';

describe('a guest’s line after we asked for their flight', () => {
	it.each([
		'XX 123', 'XX123', 'xx123', 'xx 123', 'Xx 1234', '3K 511', 'It’s XX 12', 'XX 123, 14:20', 'Our flight number is 123', 'Flug XX 123, Ankunft 14:20 Uhr', 'vol XX123', 'เที่ยวบิน XX 123', '航班XX123', '便名はXX123です', 'XX123편', 'рейс 123',
		'We land at 14:20', 'landing 2pm', 'We arrive on Friday', 'Arriving 13 November', 'We land 14:20, can you pick us up?', 'Hello! We land at 14.20. Is there a gym?', 'Wir landen um 14 Uhr', 'Ankunft am 13. November', 'Nous atterrissons à 14h20', 'Llegamos a las 14', 'Arriviamo alle 14:20', 'Прилетаем в 14:20',
		'ถึง 14.20 น.', 'เครื่องลงบ่ายสอง', '下午两点到达', '14時20分に到着します', '오후 2시에 도착해요', 'हम 2 बजे पहुँचेंगे', 'Is XX 123 on time?', 'ETA 1420', 'landing 1420',
	])('%j is one', (text) => { expect(flightAnswer(text)).toBe('sure'); });

	it.each(['14:20', '14.20 Uhr', '2:20 pm', '2 p.m.', 'at 2', '14h20', '13/11', '11/13', '13.11.', '13.11.2026', '2026-11-13', '13 Nov', 'Nov 13th', '13 novembre', '13 de noviembre', '13 ноября', '11月13日', '11월 13일', '13 พ.ย.', '13 नवंबर', 'Friday', 'am Freitag', '星期五', '金曜日', 'the 13th', 'around noon', 'Dinner at 19:00 please'])(
		'%j has a date or a time', (text) => { expect(flightAnswer(text)).toBe('maybe'); });

	it.each([
		'Do you have a gym, and can we bring our dog?', 'Thanks! I will send it when I have my ticket', 'yes', 'Yes please', 'ok', '👍', 'Thank you', 'No', 'We are 4 people', 'We need 2 rooms for 3 nights', 'Is the pool open 24/7?', '24/7', 'It costs 1.500 baht', 'around 200 baht', 'at 200 baht', '15.50 €', '+66 81 000 0001', 'The flight was 1500 baht', '1420', 'our flight was cancelled', 'we land in 2 hours', 'Villa 2', 'for 2', 'one massage of 90 minutes', '2 hours', '2시간', '2時間',
		'Can we have dinner at 19:00?', 'can we have dinner at 19:00', 'Hi, can we check in at 12:00', 'What time is breakfast on Friday', 'Is the spa open on 13 November?', 'Dinner at 19:00?', 'Können wir um 12 Uhr einchecken', 'Gibt es am Freitag Yoga?', 'Peut-on dîner à 19h30 ?', '¿Hay yoga el viernes?', 'Possiamo cenare alle 19:00', 'Можно ужин в 19:00?', 'ขออาหารเย็น 19:00 ได้ไหม', '可以19:00吃晚饭吗', '19時に夕食は食べられますか', '19시에 저녁 먹을 수 있을까요',
		'We may bring 2 friends', 'Guten Morgen', 'I sat down', 'so do we', '', undefined,
	])('%j is for the chat', (text) => { expect(flightAnswer(text)).toBeNull(); });

	it('is quick whatever someone writes', () => {
		const began = performance.now();
		for (const text of ['flight number '.repeat(100), '1'.repeat(1000), 'hi '.repeat(400), '14 '.repeat(400), 'kommen '.repeat(200), 'a1 '.repeat(400)]) flightAnswer(text);
		expect(performance.now() - began).toBeLessThan(500);
	});
});
