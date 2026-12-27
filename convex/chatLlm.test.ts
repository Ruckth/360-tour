import { expect, test } from 'vitest';
import { classifyComplexity } from './concierge/llm';

test.each([
	'What time is check-in?', 'Compare the rooms.', 'Which villa is best for 4 adults?',
	'Help me choose a quiet villa.', 'If I book direct, then what is the price?',
	'Book the pool villa for 4 adults for 3 nights under 25000 baht.',
	'แนะนำห้องสำหรับผู้ใหญ่ 4 คน', '성인 4명에게 어떤 객실을 추천하나요?'
])('takes an ordinary question as simple: %s', message => {
	expect(classifyComplexity(message)).toBe('simple');
});

test.each([
	'Compare a 3-night stay for 4 adults under THB 25000 with massage options and recommend the best plan.',
	'Plan a quiet stay for a family for 3 nights, considering wheelchair access.',
	'ช่วยวางแผนพัก 3 คืน ผู้ใหญ่ 4 คน งบไม่เกิน 25000 บาท พร้อมนวด',
	'성인 4명, 3박, 예산 25000 바트 이하로 숙소와 스파 계획을 비교해 추천해주세요.'
])('sees a planning question, which gets more thinking or the model for hard ones: %s', message => {
	expect(classifyComplexity(message)).toBe('complex');
});
