import type { EffectiveSettings } from '../../shared/siteSettings';
import type { Doc } from '../../_generated/dataModel';
import { escapeHtml, footerHtml } from '../../settings/model';
import { escapedFields } from './emails';
import { formatMoney } from './guestEmailLayout';

type Details = Doc<'bookingConfirmationDeliveries'>['details'];
export function guestConfirmation(args: Details, settings: EffectiveSettings) {
    const safe = escapedFields(args);
    return {
        subject: `Booking Confirmed: ${args.propertyName} (${args.checkIn} - ${args.checkOut})`,
        html: `
				<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px;">
					<h1 style="font-size: 24px; color: #111; margin-bottom: 8px;">Booking Confirmed!</h1>
					<p style="color: #666; font-size: 16px;">Thank you, ${safe.guestName}. Your stay at ${escapeHtml(settings.businessName)} is confirmed.</p>

					<div style="background: #f8f9fa; border-radius: 12px; padding: 24px; margin: 24px 0;">
						<h2 style="font-size: 18px; color: #111; margin: 0 0 16px;">${safe.propertyName}</h2>
						<table style="width: 100%; border-collapse: collapse;">
							<tr>
								<td style="padding: 8px 0; color: #666; font-size: 14px;">Check-in</td>
								<td style="padding: 8px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.checkIn}</td>
							</tr>
							<tr>
								<td style="padding: 8px 0; color: #666; font-size: 14px;">Check-out</td>
								<td style="padding: 8px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.checkOut}</td>
							</tr>
							<tr>
								<td style="padding: 8px 0; color: #666; font-size: 14px;">Nights</td>
								<td style="padding: 8px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.nights}</td>
							</tr>
							<tr>
								<td style="padding: 8px 0; color: #666; font-size: 14px;">Guests</td>
								<td style="padding: 8px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.guests}</td>
							</tr>
							<tr style="border-top: 1px solid #ddd;">
								<td style="padding: 12px 0 0; font-weight: 700; font-size: 16px;">Total</td>
								<td style="padding: 12px 0 0; text-align: right; font-weight: 700; font-size: 16px; color: #0ea5e9;">
					${escapeHtml(formatMoney(args.total, args.currency))}
								</td>
							</tr>
						</table>
					</div>

					<p style="color: #666; font-size: 14px;">
						We'll send you check-in instructions closer to your arrival date.
						If you have any questions, reply to this email or message us on WhatsApp.
					</p>

					${footerHtml(settings)}
				</div>
			`
    };
}

export function ownerConfirmation(args: Details & { guestPhone: string }) {
    const safe = escapedFields(args);
    return {
        subject: `New Booking: ${args.propertyName} (${args.checkIn} - ${args.checkOut})`,
        html: `
				<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px;">
					<h1 style="font-size: 24px; color: #111;">New Direct Booking!</h1>

					<div style="background: #f0fdf4; border-radius: 12px; padding: 24px; margin: 24px 0; border: 1px solid #bbf7d0;">
						<h2 style="font-size: 18px; color: #111; margin: 0 0 16px;">${safe.propertyName}</h2>
						<table style="width: 100%; border-collapse: collapse;">
							<tr>
								<td style="padding: 6px 0; color: #666; font-size: 14px;">Guest</td>
								<td style="padding: 6px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.guestName}</td>
							</tr>
							<tr>
								<td style="padding: 6px 0; color: #666; font-size: 14px;">Email</td>
								<td style="padding: 6px 0; text-align: right; font-size: 14px;"><a href="mailto:${safe.guestEmail}">${safe.guestEmail}</a></td>
							</tr>
							<tr>
								<td style="padding: 6px 0; color: #666; font-size: 14px;">Phone/WhatsApp</td>
								<td style="padding: 6px 0; text-align: right; font-size: 14px;">${safe.guestPhone}</td>
							</tr>
							<tr>
								<td style="padding: 6px 0; color: #666; font-size: 14px;">Dates</td>
								<td style="padding: 6px 0; text-align: right; font-weight: 600; font-size: 14px;">${safe.checkIn} → ${safe.checkOut} (${safe.nights} nights)</td>
							</tr>
							<tr>
								<td style="padding: 6px 0; color: #666; font-size: 14px;">Guests</td>
								<td style="padding: 6px 0; text-align: right; font-size: 14px;">${safe.guests}</td>
							</tr>
							<tr style="border-top: 1px solid #bbf7d0;">
								<td style="padding: 12px 0 0; font-weight: 700; font-size: 16px;">Revenue</td>
								<td style="padding: 12px 0 0; text-align: right; font-weight: 700; font-size: 16px; color: #16a34a;">
					${escapeHtml(formatMoney(args.total, args.currency))}
								</td>
							</tr>
						</table>
					</div>
				</div>
			`
    };
}
