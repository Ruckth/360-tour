import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { customerPhoneError, phoneLast4, plainPhoneText } from '../../shared/phone';
import { assertValidEmail } from '../../shared/validation';

// What a profile edit accepts. A leaf: the write functions are exported through the model, so nothing
// here may import another domain (customerModel imports bookings, which imports pos/model).

export const NAME_MAX = 120;
const PHONE_MAX = 40;
export const EMAIL_MAX = 200;
const NOTES_MAX = 1000;

export function text(value: string | undefined, label: string, max: number) {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length > max) throw new ConvexError(`${label} must be at most ${max} characters`);
	return trimmed || undefined;
}

/** Trims and validates a profile, with its exact-lookup fields. */
export function cleanCustomer(input: { name: string; phone?: string; email?: string; notes?: string }, previousPhone?: string) {
	const name = text(input.name, 'Name', NAME_MAX);
	if (!name) throw new ConvexError('Enter the customer name');
	// A pasted number is kept without the marks nobody can see, so search and messages read it as typed.
	const phone = text(plainPhoneText(input.phone ?? ''), 'Phone', PHONE_MAX);
	// Unrelated edits must still work for profiles saved before phone validation existed.
	const phoneError = phone !== plainPhoneText(previousPhone ?? '') ? customerPhoneError(phone) : undefined;
	if (phoneError) throw new ConvexError(phoneError);
	const email = text(input.email, 'Email', EMAIL_MAX);
	if (email) assertValidEmail(email);
	const phoneDigits = phone?.replace(/\D/g, '') || undefined;
	return {
		name,
		phone,
		phoneDigits,
		// The only writer of phoneDigits, so the ending always matches it (Customers redesign PR 3).
		phoneLast4: phoneLast4(phoneDigits),
		email,
		emailNormalized: email?.toLowerCase(),
		notes: text(input.notes, 'Notes', NOTES_MAX)
	};
}

export function customerValues(customer: { name: string; phone?: string; email?: string; notes?: string }) {
	return { name: customer.name, phone: customer.phone, email: customer.email, notes: customer.notes };
}

export function expectRevision(customer: Doc<'customers'>, expectedRevision: number | undefined) {
	// Optional only for existing API callers. The production editor always sends its loaded revision.
	if (expectedRevision !== undefined && expectedRevision !== (customer.revision ?? 0)) throw new ConvexError('This customer changed. Go back and reopen the profile before saving.');
}
