import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { appointmentAudit } from '../shared/appointmentAudit';
import { recordOrigin } from '../shared/staffTasks';

// Owned by audit; assembled only by convex/schema.ts.
export const auditTables = {
 recordChanges: defineTable({
  entityType: v.string(), entityId: v.string(), recordedAt: v.number(),
  effectiveAt: v.number(), actor: v.string(), kind: v.string(),
  appointmentId: v.optional(v.id('appointments')), at: v.optional(v.number()),
  appointmentAudit: v.optional(appointmentAudit),
  reason: v.optional(v.string()), before: v.optional(v.any()), after: v.optional(v.any()),
  /** Set when the change came through another front door, e.g. an Ask AI card. */
  origin: v.optional(recordOrigin)
 }).index('by_appointmentId_and_at', ['appointmentId', 'at']).index('by_entityType_and_entityId_and_recordedAt', ['entityType', 'entityId', 'recordedAt'])
   .index('by_entityType_and_entityId_and_kind', ['entityType', 'entityId', 'kind'])
   .index('by_entityType_and_recordedAt', ['entityType', 'recordedAt']),

 configurationHistoryIndex: defineTable({
  entityType: v.union(v.literal('property'), v.literal('room')),
  entityId: v.string(),
  propertyId: v.id('properties'),
  name: v.string(),
  slug: v.string(),
  deleted: v.boolean(),
  updatedAt: v.number()
 })
  .index('by_entityType_and_entityId', ['entityType', 'entityId'])
  .index('by_propertyId_and_entityType', ['propertyId', 'entityType'])
  .index('by_entityType_and_deleted', ['entityType', 'deleted']),
};
