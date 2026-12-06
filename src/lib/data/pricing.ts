import { DIRECT_LATE_CHECKOUT_LOCAL, FREE_ARRIVAL_PICKUP_MIN_NIGHTS } from 'convex/shared/guestPolicy';

export interface OTAPricing {
	platform: 'booking.com' | 'airbnb' | 'agoda';
	displayName: string;
	nightlyRate: number;
	serviceFeePercent: number;
	cleaningFee: number;
	logo: string;
}

export type DirectBenefitKey = 'arrivalPickup' | 'welcomeBasket' | 'lateCheckout' | 'allInPrice' | 'directSupport';

export interface DirectBenefit {
	/** Message key under `GuestPolicy.benefits`; the cancellation item (live Settings text) has none. */
	key?: DirectBenefitKey;
	benefit: string;
	directOnly: boolean;
}

export interface PropertyPricing {
	propertyId: string;
	directRate: number;
	otaPricing: OTAPricing[];
	directBenefits: DirectBenefit[];
}

/**
 * Direct-booking perks, from the owner decisions in convex/shared/guestPolicy (W11). English fallbacks;
 * guests read `GuestPolicy.benefits`. Late check-out and the all-in claim show only when their live
 * facts allow them, and the cancellation rule is Settings text: the helper adds both live.
 */
export const directBenefits: DirectBenefit[] = [
	{ key: 'arrivalPickup', benefit: `Free airport pickup on arrival for direct stays of ${FREE_ARRIVAL_PICKUP_MIN_NIGHTS}+ nights`, directOnly: true },
	{ key: 'welcomeBasket', benefit: 'Welcome basket', directOnly: true },
	{ key: 'lateCheckout', benefit: `Late check-out until ${DIRECT_LATE_CHECKOUT_LOCAL}`, directOnly: true },
	{ key: 'allInPrice', benefit: 'All-in direct rates, VAT and service charge included', directOnly: true },
	{ key: 'directSupport', benefit: 'Direct WhatsApp support', directOnly: true }
];

export const propertyPricingData: PropertyPricing[] = [
	{
		propertyId: 'pool-villa',
		directRate: 8500,
		otaPricing: [
			{
				platform: 'booking.com',
				displayName: 'Booking.com',
				nightlyRate: 8500,
				serviceFeePercent: 14,
				cleaningFee: 800,
				logo: 'B'
			},
			{
				platform: 'airbnb',
				displayName: 'Airbnb',
				nightlyRate: 8500,
				serviceFeePercent: 14,
				cleaningFee: 600,
				logo: 'A'
			},
			{
				platform: 'agoda',
				displayName: 'Agoda',
				nightlyRate: 8500,
				serviceFeePercent: 12,
				cleaningFee: 700,
				logo: 'AG'
			}
		],
		directBenefits
	},
	{
		propertyId: 'garden-suite',
		directRate: 4500,
		otaPricing: [
			{
				platform: 'booking.com',
				displayName: 'Booking.com',
				nightlyRate: 4500,
				serviceFeePercent: 14,
				cleaningFee: 500,
				logo: 'B'
			},
			{
				platform: 'airbnb',
				displayName: 'Airbnb',
				nightlyRate: 4500,
				serviceFeePercent: 14,
				cleaningFee: 400,
				logo: 'A'
			},
			{
				platform: 'agoda',
				displayName: 'Agoda',
				nightlyRate: 4500,
				serviceFeePercent: 12,
				cleaningFee: 450,
				logo: 'AG'
			}
		],
		directBenefits
	},
	{
		propertyId: 'penthouse',
		directRate: 12000,
		otaPricing: [
			{
				platform: 'booking.com',
				displayName: 'Booking.com',
				nightlyRate: 12000,
				serviceFeePercent: 14,
				cleaningFee: 1200,
				logo: 'B'
			},
			{
				platform: 'airbnb',
				displayName: 'Airbnb',
				nightlyRate: 12000,
				serviceFeePercent: 14,
				cleaningFee: 900,
				logo: 'A'
			},
			{
				platform: 'agoda',
				displayName: 'Agoda',
				nightlyRate: 12000,
				serviceFeePercent: 12,
				cleaningFee: 1000,
				logo: 'AG'
			}
		],
		directBenefits
	}
];

export function getPricingByPropertyId(propertyId: string): PropertyPricing | undefined {
	return propertyPricingData.find((p) => p.propertyId === propertyId);
}
