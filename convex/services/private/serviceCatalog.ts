import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { satangToBaht } from '../../shared/money';
import { serviceMinutes } from '../../shared/appointmentWindow';
import { sameRangedPrice, type RangedPrice } from '../../shared/rangedPrice';
import { buildServiceRangeOffer, type ServiceRangeOffer } from '../../shared/serviceRange';
import { serviceOptions, type ServiceOption } from '../../shared/serviceOptions';
import { refuse } from '../../shared/refuse';

type Service = Pick<Doc<'services'>, 'options' | 'durationMin' | 'price' | 'rangedPrice'>;

export function findServiceOption(service: Service, durationMin = service.durationMin) {
	return serviceOptions(service).find(option => option.durationMin === durationMin);
}

export function resolveServiceOption(service: Service, durationMin?: number) {
	const option = findServiceOption(service, durationMin);
	if (!option) throw new ConvexError({ code: 'UNKNOWN_DURATION', message: 'This duration is unavailable for the service.' });
	return option;
}

/** A service price as a refusal names it. */
export const servicePriceText = (price: number, currency: string) =>
	`${currency === 'THB' ? '฿' : `${currency} `}${satangToBaht(price).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

export function assertServicePrice(price: number, currency: string, expectedPrice?: number) {
	if (expectedPrice === undefined || expectedPrice === price) return;
	throw new ConvexError({ code: 'SERVICE_PRICE_CHANGED', message: `The price changed to ${servicePriceText(price, currency)}. Review and try again.` });
}

export function assertServiceOptionMatch(option: ServiceOption, currency: string, expectedPrice?: number, expectedRange?: RangedPrice | null) {
	if (expectedRange !== undefined) {
		const expected = expectedRange ?? undefined;
		if (!sameRangedPrice(option.rangedPrice, expected)) {
			throw new ConvexError({ code: 'SERVICE_PRICE_CHANGED', message: 'The service pricing terms changed. Review and try again.' });
		}
	}
	assertServicePrice(option.price, currency, expectedPrice);
}

export async function activeServiceById(ctx: QueryCtx, serviceId: Id<"services">) {
  const service = await ctx.db.get(serviceId);
  return service?.status === "active" ? service : null;
}

export function publicService(service: Doc<"services">) {
  return {
    slug: service.slug,
    name: service.name,
    description: service.description.slice(0, 1000),
    category: service.category,
    durationMin: service.durationMin,
    price: service.price,
    ...(service.rangedPrice ? { rangedPrice: service.rangedPrice } : {}),
    options: serviceOptions(service),
    currency: service.currency,
    ...(service.imageUrl ? { imageUrl: service.imageUrl } : {}),
  };
}

export function catalogFilter(value?: string): string | undefined {
  const text = value?.trim();
  if (text && text.length > 100) refuse("refused", "Search is too long");
  return text || undefined;
}

export function catalogCategory(value?: string): string | undefined {
  return value?.trim() || undefined;
}

export function serviceQuery(
  ctx: QueryCtx,
  args: { category?: string; query?: string },
) {
  const category = catalogCategory(args.category);
  const query = catalogFilter(args.query);
  if (query)
    return ctx.db.query("services").withSearchIndex("search_name", (q) => {
      const search = q.search("name", query).eq("status", "active");
      return category ? search.eq("category", category) : search;
    });
  return ctx.db
    .query("services")
    .withIndex("by_status_and_category", (q) =>
      category
        ? q.eq("status", "active").eq("category", category)
        : q.eq("status", "active"),
    );
}

/** Walk distinct indexed categories, skipping whole groups instead of scanning all services. */
export async function serviceCategories(
  ctx: QueryCtx,
  limit: number,
  after?: string,
) {
  const categories: Array<{ name: string; imageUrl?: string }> = [];
  let previous = after;
  for (let index = 0; index <= limit; index++) {
    const service = await ctx.db
      .query("services")
      .withIndex("by_status_and_category", (q) =>
        previous === undefined
          ? q.eq("status", "active")
          : q.eq("status", "active").gt("category", previous),
      )
      .first();
    if (!service) return { categories, nextCategory: null };
    if (index === limit) return { categories, nextCategory: previous ?? null };
    categories.push({
      name: service.category,
      ...(service.imageUrl ? { imageUrl: service.imageUrl } : {}),
    });
    previous = service.category;
  }
  return { categories, nextCategory: null };
}

/** Rebuilds the disclosure for a new deposit from today's catalog and booked start. */
export async function currentServiceDepositOffer(ctx: QueryCtx, appointment: Doc<'appointments'>): Promise<ServiceRangeOffer | undefined> {
	const service = await ctx.db.get(appointment.serviceId);
	if (!service || service.status !== 'active' || service.currency !== appointment.currency) {
		return undefined;
	}
	const durationMin = Math.round(serviceMinutes(appointment));
	const option = findServiceOption(service, durationMin);
	if (!option?.rangedPrice) {
		return undefined;
	}
	return buildServiceRangeOffer({
		serviceId: service._id,
		serviceSlug: service.slug,
		serviceName: service.name,
		durationMin: option.durationMin,
		start: appointment.start,
		currency: service.currency,
		rangedPrice: option.rangedPrice,
	});
}
