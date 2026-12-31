import type { GenericDatabaseReader, SchemaDefinition, TableDefinition } from 'convex/server';
import { stream, type StreamDatabaseReader } from 'convex-helpers/server/stream';
import type { DataModel, TableNames } from '../_generated/dataModel';
import type schema from '../schema';

/**
 * The indexes `stream` walks, in the words of the data model. The helper needs only the order of their fields,
 * and importing the real schema for that makes every function whose code reaches it build all the app's tables
 * first: about 12 ms a call. `tests/unit/convex-streams.test.ts` holds this list to the schema.
 */
export const STREAM_INDEXES = {
  appointments: { by_attendeeId_and_start: ['attendeeId', 'start', '_creationTime'] },
  bookings: { by_customerId_and_checkIn: ['customerId', 'checkIn', '_creationTime'] },
  commerceAdjustments: { by_targetType_and_targetId_and_recordedAt: ['targetType', 'targetId', 'recordedAt', '_creationTime'] },
  customerFiles: {
    by_customerId_and_deletedAt_and_area_and_takenAt: ['customerId', 'deletedAt', 'area', 'takenAt', '_creationTime'],
    by_customerId_and_deletedAt_and_kind_and_takenAt: ['customerId', 'deletedAt', 'kind', 'takenAt', '_creationTime'],
    by_customerId_and_deletedAt_and_takenAt: ['customerId', 'deletedAt', 'takenAt', '_creationTime'],
  },
  customerMetrics: {
    by_active_and_houseUntil: ['active', 'houseUntil', '_creationTime'],
    by_active_and_lastStay: ['active', 'lastStay', '_creationTime'],
    by_active_and_nextIn: ['active', 'nextIn', '_creationTime'],
    by_active_and_quietFrom: ['active', 'quietFrom', '_creationTime'],
    by_active_and_spend: ['active', 'spend', '_creationTime'],
    by_active_and_vip_and_spend: ['active', 'vip', 'spend', '_creationTime'],
  },
  customers: {
    by_archivedAt: ['archivedAt', '_creationTime'],
    by_phoneLast4_and_archivedAt: ['phoneLast4', 'archivedAt', '_creationTime'],
  },
  customerTagLinks: { by_tagId_and_addedAt: ['tagId', 'addedAt', '_creationTime'] },
  recordChanges: { by_appointmentId_and_at: ['appointmentId', 'at', '_creationTime'] },
  stockReorderPoints: { by_branchId_and_variantId: ['branchId', 'variantId', '_creationTime'] },
  // Walked by creation time only.
  sessionGrants: {},
  vouchers: {},
} as const satisfies { [Table in TableNames]?: { [Index in keyof DataModel[Table]['indexes']]?: Readonly<DataModel[Table]['indexes'][Index]> } };

const tables = Object.fromEntries(Object.entries(STREAM_INDEXES).map(([table, indexes]) => [table, {
  // The helper adds `_creationTime` itself.
  indexes: Object.entries(indexes as Record<string, readonly string[]>).map(([indexDescriptor, fields]) => ({ indexDescriptor, fields: fields.slice(0, -1) })),
}]));

type Listed = typeof STREAM_INDEXES;
type Tables = (typeof schema)['tables'];
/** The schema with only what STREAM_INDEXES lists, so asking for another table or index is a type error, not a failed call. */
type Walked = SchemaDefinition<{
  [Table in keyof Listed]: Tables[Table] extends TableDefinition<infer Row, infer Indexes, infer Search, infer Vector> ? TableDefinition<Row, Pick<Indexes, keyof Indexes & keyof Listed[Table]>, Search, Vector> : never;
}, true>;

/** `stream(reader, schema)` without loading the schema: for the tables and indexes in STREAM_INDEXES only. */
export function streams(reader: GenericDatabaseReader<DataModel>): StreamDatabaseReader<Walked> {
  return stream(reader as unknown as Parameters<typeof stream<Walked>>[0], { tables } as unknown as Walked);
}
