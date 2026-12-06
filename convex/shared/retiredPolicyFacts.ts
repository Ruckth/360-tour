/**
 * AI-eval fixtures that repeated guest policy facts (times, late check-out, cancellation, holds). Those
 * facts now come only from Settings (shared/guestPolicy, W11). A copy stored by an earlier seed is
 * matched by its exact fixture identity (fixture author and source, title and text), so a fact staff
 * edited or wrote is never matched: published fact search skips these rows on every deployment at once,
 * and the AI-eval seed deletes them.
 */
const FIXTURE_AUTHOR = 'ai-eval-seed@test.local';
const FIXTURE_SOURCE = 'AI-EVAL fixture';
export const RETIRED_POLICY_FACTS = [
	{
		title: '[AI-EVAL] Check-in and check-out times',
		body: 'Check-in is from 2:00 PM and check-out is by 11:00 AM (Koh Samui time). Direct bookings get a free late check-out until 2:00 PM, subject to availability. Early check-in can be arranged if the villa is ready — just let us know your arrival time.'
	},
	{
		title: '[AI-EVAL] Cancellation policy',
		body: 'Free cancellation up to 48 hours before check-in. Cancellations within 48 hours of arrival, or no-shows, are charged the first night. Unpaid chat bookings expire automatically after 24 hours.'
	}
] as const;

export function isRetiredPolicyFixture(row: { createdByAdminEmail?: string; source: string; title: string; body: string }) {
	return row.createdByAdminEmail === FIXTURE_AUTHOR && row.source === FIXTURE_SOURCE
		&& RETIRED_POLICY_FACTS.some(fact => row.title === fact.title && row.body === fact.body);
}
