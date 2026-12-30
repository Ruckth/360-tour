import { api, internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { ActionCtx } from '../../_generated/server';
import { assertCapacity, assertStayDates } from '../../bookings/model';
import { capacityFor } from '../../shared/guestCapacity';
import { calculateStayRange } from '../../shared/stayRange';
import { calculateDirectQuote, maxSavings } from '../../shared/pricing';
import { realPictures } from '../../shared/pictures';
import { humanToolResult } from './presentation';
import { ToolArgs } from './types';

function findProperty(properties: Doc<'properties'>[], slug: unknown): Doc<'properties'> | null {
  if (typeof slug !== 'string') return null;
  return properties.find((p) => p.slug === slug) ?? null;
}

function rangedStay(property: Doc<'properties'>, nights: number) {
  if (!property.rangedPrice) return undefined;
  return {
    nightlyMinimum: property.rangedPrice.minimum, nightlyMaximum: property.rangedPrice.maximum,
    ...calculateStayRange(property.rangedPrice, property, nights),
    conditions: property.rangedPrice.conditions,
    next: 'Quote the range and deposit. Staff will set the final price from the displayed conditions.',
  };
}

async function ownerOtaQuotes(ctx: ActionCtx, slug: string, nights: number) {
  const comparison = await ctx.runQuery(api.catalog.properties.getOtaComparison, { slug });
  return (comparison?.rates ?? []).map(({ platform, nightlyRate }) => ({
    platform,
    nightlyRate,
    total: nightlyRate * nights
  }));
}

export async function checkAvailability(ctx: ActionCtx, fnArgs: ToolArgs, properties: Doc<'properties'>[]): Promise<string> {
  const property = findProperty(properties, fnArgs.propertySlug);
  if (!property) return humanToolResult({ error: 'Property not found' });

  const checkIn = String(fnArgs.checkIn);
  const checkOut = String(fnArgs.checkOut);

  const nights = assertStayDates(checkIn, checkOut);
  const [available, ota] = await Promise.all([
    ctx.runQuery(api.bookings.calendar.availability.isAvailable, { propertyId: property._id, checkIn, checkOut }),
    property.rangedPrice ? [] : ownerOtaQuotes(ctx, property.slug, nights)
  ]);

  const range = rangedStay(property, nights);
  if (range) return humanToolResult({ property: property.name, checkIn, checkOut, nights, available, range, currency: property.currency });
  const quote = calculateDirectQuote(property, nights);

  return humanToolResult({
    property: property.name,
    checkIn,
    checkOut,
    nights,
    available,
    pricePerNight: property.pricePerNight,
    directPrice: Math.round(quote.directTotal / Math.max(nights, 1)),
    totalDirect: quote.directTotal,
    ...(ota.length > 0 ? { totalOTA: Math.max(...ota.map((o) => o.total)) } : {}),
    currency: property.currency
  });
}

export async function calculatePrice(ctx: ActionCtx, fnArgs: ToolArgs, properties: Doc<'properties'>[]): Promise<string> {
  const property = findProperty(properties, fnArgs.propertySlug);
  if (!property) return humanToolResult({ error: 'Property not found' });

  const nights = Number(fnArgs.nights);
  if (fnArgs.guests !== undefined) assertCapacity(property, Number(fnArgs.guests));
  const range = rangedStay(property, nights);
  if (range) return humanToolResult({ property: property.name, nights, range, currency: property.currency });
  const quote = calculateDirectQuote(property, nights);
  const otaComparison = await ownerOtaQuotes(ctx, property.slug, nights);

  return humanToolResult({
    property: property.name,
    nights,
    guests: fnArgs.guests ?? 'any',
    maxGuests: property.maxGuests,
    pricePerNight: property.pricePerNight,
    listedTotal: quote.subtotal,
    discountPercent: quote.discountPercent,
    discountAmount: quote.discountAmount,
    directTotal: quote.directTotal,
    ...(otaComparison.length > 0
      ? { otaComparison, maxSavings: maxSavings(quote.directTotal, otaComparison.map((o) => o.total)) }
      : {}),
    currency: property.currency
  });
}

export async function getPropertyDetails(fnArgs: ToolArgs, properties: Doc<'properties'>[]): Promise<string> {
  const property = findProperty(properties, fnArgs.propertySlug);
  if (!property) return humanToolResult({ error: 'Property not found' });

  const oneNightQuote = calculateDirectQuote(property, 1);

  return humanToolResult({
    name: property.name,
    imageUrl: realPictures(property.images)[0],
    slug: property.slug,
    tagline: property.tagline,
    description: property.description,
    ...(property.rangedPrice ? { range: rangedStay(property, 1) } : { pricePerNight: property.pricePerNight, directPrice: oneNightQuote.directTotal }),
    currency: property.currency,
    maxGuests: property.maxGuests,
    bedrooms: property.bedrooms,
    bathrooms: property.bathrooms,
    area: property.area,
    amenities: property.amenities,
    has360Tour: true
  });
}

export async function listProperties(properties: Doc<'properties'>[]): Promise<string> {
  const list = properties.map((p) => {
    const oneNightQuote = calculateDirectQuote(p, 1);
    return {
      name: p.name,
      imageUrl: realPictures(p.images)[0],
      currency: p.currency,
      slug: p.slug,
      tagline: p.tagline,
      ...(p.rangedPrice ? { range: rangedStay(p, 1) } : { pricePerNight: p.pricePerNight, directPrice: oneNightQuote.directTotal }),
      maxGuests: p.maxGuests,
      bedrooms: p.bedrooms
    };
  });
  return humanToolResult({ properties: list, currency: properties[0]?.currency ?? 'THB' });
}


/** Which villas are free for one stay, with the same availability and price rules as checkAvailability. */
export async function findAvailableVillas(ctx: ActionCtx, fnArgs: ToolArgs, properties: Doc<'properties'>[]): Promise<string> {
  const checkIn = String(fnArgs.checkIn);
  const checkOut = String(fnArgs.checkOut);
  const nights = assertStayDates(checkIn, checkOut);
  const guests = typeof fnArgs.guests === 'number' ? fnArgs.guests : undefined;
  const fits = (p: Doc<'properties'>) => guests === undefined || guests <= capacityFor(p, { staff: false });
  const candidates = properties.filter(fits);
  const freeIds = new Set(await ctx.runQuery(internal.bookings.calendar.availability.freeStays, {
    propertyIds: candidates.map((p) => p._id), checkIn, checkOut
  }));

  const free = candidates.filter((p) => freeIds.has(p._id)).map((p) => {
    const quote = calculateDirectQuote(p, nights);
    return {
      name: p.name,
      slug: p.slug,
      imageUrl: realPictures(p.images)[0],
      tagline: p.tagline,
      maxGuests: p.maxGuests,
      bedrooms: p.bedrooms,
      currency: p.currency,
      nights,
      ...(p.rangedPrice ? { range: rangedStay(p, nights) } : {
        pricePerNight: p.pricePerNight,
        listedTotal: quote.subtotal,
        discountPercent: quote.discountPercent,
        discountAmount: quote.discountAmount,
        directTotal: quote.directTotal
      })
    };
  });

  return humanToolResult({
    checkIn,
    checkOut,
    nights,
    ...(guests !== undefined ? { guests } : {}),
    currency: properties[0]?.currency ?? 'THB',
    properties: free,
    notAvailable: candidates.filter((p) => !freeIds.has(p._id)).map((p) => p.name),
    tooSmall: properties.filter((p) => !fits(p)).map((p) => ({ name: p.name, slug: p.slug, maxGuests: p.maxGuests }))
  });
}

/** Stay add-ons are sold by the resort at the desk; no guest path (chat, website, My trip) adds one. */
export async function listStayAddOns(ctx: ActionCtx, fnArgs: ToolArgs, properties: Doc<'properties'>[]): Promise<string> {
  const property = fnArgs.propertySlug === undefined ? null : findProperty(properties, fnArgs.propertySlug);
  if (fnArgs.propertySlug !== undefined && !property) return humanToolResult({ error: 'Property not found' });

  const rows = await ctx.runQuery(internal.bookings.stayAddOns.listForChat, property ? { propertyId: property._id } : {});
  const addOns = rows.flatMap(({ propertyIds, ...addOn }) => {
    if (property || !propertyIds) return [addOn];
    // Only villas guests can see are named; an add-on for none of them is not offered.
    const villas = properties.filter((p) => propertyIds.includes(p._id)).map((p) => p.name);
    return villas.length ? [{ ...addOn, onlyAtVillas: villas }] : [];
  });

  return humanToolResult({
    ...(property ? { property: property.name } : {}),
    addOns,
    howToAdd: 'Guests cannot add these in chat or on the website. The resort arranges them: offer to ask the team, and never say one has been added, reserved or confirmed.'
  });
}
