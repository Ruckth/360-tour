import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { serviceOptions } from '../../shared/serviceOptions';
import type { QueryCtx } from '../../_generated/server';
import { paymentGet } from './tillPayments';

type CatalogueReads = {
  property(id: Id<'properties'>): Promise<Doc<'properties'> | null>;
  service(id: Id<'services'>): Promise<Doc<'services'> | null>;
};

/** An unbound catalog row has no guest agreement to preserve after its pricing mode changes. */
export async function catalogueCollectionIssue(lines: readonly Doc<'orderLines'>[], reads: CatalogueReads) {
  for (const line of lines) {
    if (line.kind === 'room' && line.propertyId && !line.bookingId) {
      if ((await reads.property(line.propertyId))?.rangedPrice) {
        return { code: 'RANGED_ROOM_DIRECT_SALE', message: `${line.name} now uses ranged pricing. Remove the room row and create a stay booking to review the deposit.` };
      }
    }
    if (line.kind === 'service' && line.serviceId && !line.appointmentId) {
      const service = await reads.service(line.serviceId);
      if (!service) continue;
      const options = serviceOptions(service);
      const option = options.find(row => row.durationMin === (line.durationMin ?? service.durationMin));
      if (option?.rangedPrice || (!option && options.some(row => row.rangedPrice))) {
        return { code: 'RANGED_SERVICE_DIRECT_SALE', message: `${line.name} now uses ranged pricing. Remove the service row and book an appointment to review the deposit.` };
      }
    }
  }
  return null;
}

export async function assertCatalogueCollection(ctx: QueryCtx, lines: readonly Doc<'orderLines'>[]) {
  const properties = new Map<Id<'properties'>, Promise<Doc<'properties'> | null>>();
  const services = new Map<Id<'services'>, Promise<Doc<'services'> | null>>();
  const issue = await catalogueCollectionIssue(lines, {
    property(id) {
      const doc = properties.get(id) ?? paymentGet(ctx, id);
      properties.set(id, doc);
      return doc;
    },
    service(id) {
      const doc = services.get(id) ?? paymentGet(ctx, id);
      services.set(id, doc);
      return doc;
    },
  });
  if (issue) throw new ConvexError(issue);
}
