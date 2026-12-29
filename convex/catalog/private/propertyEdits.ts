import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { catalogueFields, catalogueRevision, recordCatalogueEdit } from '../../commerce/model';
import { reserveWrites } from '../../lib/readBudget';
import { allowedImageUrl, propertyMediaHost } from '../../shared/imageUrls';
import { amount, imageUrl } from '../../shared/validation';
import { scheduleVillaInvalidation } from './villaInvalidation';
import { refuse } from '../../shared/refuse';
import { logConfiguration } from '../../audit/model';
import { readEnv } from '../../lib/env';

export function propertyImageUrl(value: string) {
  return allowedImageUrl(value, propertyMediaHost(readEnv('R2_PUBLIC_BASE_URL'))) ? value : imageUrl(value);
}

type Property = Doc<'properties'>;
type PropertyPatch = Partial<Pick<Property,
  'slug' | 'name' | 'tagline' | 'description' | 'pricePerNight' | 'rangedPrice' | 'currency' | 'maxGuests' | 'deskExtraGuests' | 'bedrooms' |
  'bathrooms' | 'area' | 'amenities' | 'images' | 'directDiscountPercent' | 'status' | 'tourRoomIds' | 'calendarColor' | 'staffReplyHours' | 'translations'
>>;

async function preparePropertyEdit(ctx: MutationCtx, before: Property, patch: PropertyPatch, actor: string) {
  return {
    ...await catalogueFields(before, patch),
    apply: async ({ revisionAfter, recordedAt }: { revisionAfter: number; recordedAt: number }) => {
      const contentChanged = (['name', 'tagline', 'description'] as const).some(
        field => patch[field] !== undefined && patch[field] !== before[field],
      ) || (patch.amenities !== undefined && patch.amenities.join('\n') !== before.amenities.join('\n'));
      // The calendar colour, callback time and desk allowance never appear on cached villa pages.
      const guestVisible = Object.keys(patch).some(field => field !== 'calendarColor' && field !== 'staffReplyHours' && field !== 'deskExtraGuests');
      const changes = {
        ...patch, revision: revisionAfter, ...(contentChanged ? { englishEditedAt: recordedAt } : {}),
        ...(guestVisible ? { guestEditedAt: recordedAt } : {}),
      };
      // Property, configuration history and its discovery index.
      reserveWrites(ctx, 3);
      await ctx.db.patch(before._id, changes);
      await logConfiguration(ctx, actor, 'updated', before, { ...before, ...changes }, 'property');
      if (guestVisible && (before.status === 'active' || patch.status === 'active')) {
        await scheduleVillaInvalidation(ctx, before.slug, patch.slug ?? before.slug);
      }
      return [];
    },
  };
}

export function propertyNightlyPrice(price: number) {
  return amount(price, 'Price per night', { integer: true });
}

export function preparePropertyPriceEdit(ctx: MutationCtx, before: Property, price: number, actor: string) {
  if (before.rangedPrice) refuse('refused', 'Edit the nightly range in villa details.');
  return preparePropertyEdit(ctx, before, { pricePerNight: propertyNightlyPrice(price) }, actor);
}

export async function savePropertyEdit(ctx: MutationCtx, before: Property, patch: PropertyPatch, actor: string, expectedRevision?: number) {
  const target = { targetType: 'property', targetId: before._id } as const;
  const revision = catalogueRevision(target, before, expectedRevision);
  const edit = await preparePropertyEdit(ctx, before, patch, actor);
  await recordCatalogueEdit(ctx, actor, target, revision, edit);
}
