import type { RangedPrice } from './rangedPrice';

/** A bookable service duration and its price in satang (scalar projects minimum when ranged). */
export type ServiceOption = { durationMin: number; price: number; rangedPrice?: RangedPrice };

type Service = ServiceOption & { options?: readonly ServiceOption[] };

/** Return options in duration order, falling back to the stored default terms. */
export function serviceOptions(service: Service): ServiceOption[] {
	return service.options?.length
		? [...service.options].sort((a, b) => a.durationMin - b.durationMin)
		: [{
			durationMin: service.durationMin,
			price: service.price,
			...(service.rangedPrice ? { rangedPrice: service.rangedPrice } : {}),
		}];
}

export function isRangedServiceOption(option: Pick<ServiceOption, 'rangedPrice'>): boolean {
	return Boolean(option.rangedPrice);
}

export function serviceOptionBounds(option: Pick<ServiceOption, 'price' | 'rangedPrice'>) {
	return option.rangedPrice
		? { minimum: option.rangedPrice.minimum, maximum: option.rangedPrice.maximum }
		: { minimum: option.price, maximum: option.price };
}
