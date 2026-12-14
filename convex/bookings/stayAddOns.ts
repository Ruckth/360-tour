import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { adminMutation, adminQuery, canAccessResortDesk } from '../auth/model';
import { attachServiceImage } from '../services/model';
import { vatProfile } from '../shared/commerce/validators';
import {
  changedIntakePreferences,
  intakePreferencesValidator,
  stayAddOnQuestionBaseline,
  stayAddOnQuestionCatalog,
} from '../shared/intakeCatalog';
import { assertPrice } from '../shared/orderMath';
import { refuse } from '../shared/refuse';
import {
  DEFAULT_STAY_ADD_ON_CURRENCY,
  DEFAULT_STAY_ADD_ON_NOTICE_HOURS,
  isValidStayAddOnNoticeHours,
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_MAX_LIMIT,
  STAY_ADD_ON_NAME_MAX,
  stayAddOnChargeUnitValidator,
  stayAddOnMaxScopeValidator,
  stayAddOnPropertyScopeValidator,
  type StayAddOnChargeUnit,
  type StayAddOnMaxScope,
  type StayAddOnPropertyScope,
} from '../shared/stayAddOns';
import { MAX_CALENDAR_VILLAS } from './private/stays';

const MAX_CATALOGUE_ITEMS = 200;
const MAX_HISTORY_ITEMS = 50;

const maxByPropertyValidator = v.record(v.id('properties'), v.number());

type ValidatedAddOnFields = {
  name: string;
  description: string;
  price: number;
  currency: string;
  chargeUnit: StayAddOnChargeUnit;
  vatProfile: Infer<typeof vatProfile>;
  noticeHours: number;
  maxScope: StayAddOnMaxScope;
  maxPerStay: number | undefined;
  maxByPropertyId: Record<Id<'properties'>, number> | undefined;
  propertyScope: StayAddOnPropertyScope;
  propertyIds: Id<'properties'>[];
  requiresConfirmation: boolean;
  questionPreferences: Record<string, 'off' | 'optional' | 'required'>;
};

async function requireResortBookingAccess(ctx: QueryCtx & { operationsAccess?: Parameters<typeof canAccessResortDesk>[0]['operationsAccess'] }) {
  if (!(await canAccessResortDesk(ctx, 'bookings'))) {
    refuse('not_authorized', 'Resort desk booking access is required.');
  }
}

function cleanName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > STAY_ADD_ON_NAME_MAX) {
    refuse('refused', `Enter a name of 1–${STAY_ADD_ON_NAME_MAX} characters.`);
  }
  return trimmed;
}

function cleanDescription(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > STAY_ADD_ON_DESCRIPTION_MAX) {
    refuse('refused', `Description must be at most ${STAY_ADD_ON_DESCRIPTION_MAX} characters.`);
  }
  return trimmed;
}

function cleanCurrency(raw: string | undefined): string {
  const value = (raw ?? DEFAULT_STAY_ADD_ON_CURRENCY).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(value)) {
    refuse('refused', 'Currency must be a 3-letter code.');
  }
  return value;
}

function cleanNoticeHours(hours: number | undefined): number {
  const value = hours ?? DEFAULT_STAY_ADD_ON_NOTICE_HOURS;
  if (!isValidStayAddOnNoticeHours(value)) {
    refuse('refused', 'Choose a notice window of 12, 24, 48 or 72 hours.');
  }
  return value;
}

function assertLimitInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > STAY_ADD_ON_MAX_LIMIT) {
    refuse('refused', `${label} must be a whole number between 1 and ${STAY_ADD_ON_MAX_LIMIT}.`);
  }
  return value;
}

async function validateFields(
  ctx: MutationCtx,
  input: {
    name: string;
    description: string;
    price: number;
    currency?: string;
    chargeUnit: StayAddOnChargeUnit;
    vatProfile: Infer<typeof vatProfile>;
    noticeHours?: number;
    maxScope: StayAddOnMaxScope;
    maxPerStay?: number;
    maxByPropertyId?: Record<Id<'properties'>, number>;
    propertyScope: StayAddOnPropertyScope;
    propertyIds: Id<'properties'>[];
    requiresConfirmation: boolean;
    questionPreferences: Record<string, 'off' | 'optional' | 'required'>;
  },
  existingPropertyIds?: ReadonlySet<Id<'properties'>>,
): Promise<ValidatedAddOnFields> {
  const name = cleanName(input.name);
  const description = cleanDescription(input.description);
  assertPrice(input.price);
  const currency = cleanCurrency(input.currency);
  const noticeHours = cleanNoticeHours(input.noticeHours);
  const questionPreferences = changedIntakePreferences(
    stayAddOnQuestionCatalog,
    stayAddOnQuestionBaseline,
    input.questionPreferences,
  );

  // Validate villas scope and referenced properties.
  const propertyIds: Id<'properties'>[] = [];
  if (input.propertyScope === 'selected') {
    const uniqueIds = [...new Set(input.propertyIds)];
    if (uniqueIds.length === 0) {
      refuse('refused', 'Choose at least one villa when limiting to selected villas.');
    }
    for (const propertyId of uniqueIds) {
      const property = await ctx.db.get(propertyId);
      if (!property) {
        refuse('refused', 'Selected villa was not found.');
      }
      if (property.status === 'archived' && !existingPropertyIds?.has(propertyId)) {
        refuse('refused', `Villa "${property.name}" is archived and cannot be added.`);
      }
      propertyIds.push(propertyId);
    }
  }

  // Validate maximum limits.
  let maxPerStay: number | undefined;
  let maxByPropertyId: Record<Id<'properties'>, number> | undefined;
  if (input.maxScope === 'per_stay') {
    if (input.maxPerStay === undefined) {
      refuse('refused', 'Enter a maximum per stay.');
    }
    maxPerStay = assertLimitInteger(input.maxPerStay, 'Maximum per stay');
  } else if (input.maxScope === 'per_property') {
    const entries = Object.entries(input.maxByPropertyId ?? {}) as Array<[Id<'properties'>, number]>;
    if (entries.length === 0) {
      refuse('refused', 'Enter a maximum for at least one villa.');
    }
    const allowedSet = input.propertyScope === 'selected' ? new Set(propertyIds) : null;
    const normalized: Record<Id<'properties'>, number> = {};
    for (const [propertyId, limit] of entries) {
      const property = await ctx.db.get(propertyId);
      if (!property) {
        refuse('refused', 'Maximum references a villa that was not found.');
      }
      if (allowedSet && !allowedSet.has(propertyId)) {
        refuse('refused', `Villa "${property.name}" is not included in the selected villas.`);
      }
      normalized[propertyId] = assertLimitInteger(limit, `Maximum for ${property.name}`);
    }
    maxByPropertyId = normalized;
  }

  return {
    name,
    description,
    price: input.price,
    currency,
    chargeUnit: input.chargeUnit,
    vatProfile: input.vatProfile,
    noticeHours,
    maxScope: input.maxScope,
    maxPerStay,
    maxByPropertyId,
    propertyScope: input.propertyScope,
    propertyIds,
    requiresConfirmation: input.requiresConfirmation,
    questionPreferences,
  };
}

function stayAddOnSnapshot(doc: Doc<'stayAddOns'>) {
  return {
    name: doc.name,
    description: doc.description,
    hasPhoto: Boolean(doc.imageUrl),
    price: doc.price,
    currency: doc.currency,
    chargeUnit: doc.chargeUnit,
    vatProfile: doc.vatProfile,
    noticeHours: doc.noticeHours,
    maxScope: doc.maxScope,
    maxPerStay: doc.maxPerStay ?? null,
    maxByPropertyId: doc.maxByPropertyId ?? null,
    propertyScope: doc.propertyScope,
    propertyIds: doc.propertyIds,
    requiresConfirmation: doc.requiresConfirmation,
    questionPreferences: doc.questionPreferences,
    status: doc.status,
  };
}

async function deleteOldPhotoIfPresent(ctx: MutationCtx, storageId: Id<'_storage'> | undefined) {
  if (!storageId) return;
  if (await ctx.db.system.get(storageId)) {
    await ctx.storage.delete(storageId);
  }
}

export const listStayAddOns = adminQuery({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireResortBookingAccess(ctx);
    const active = await ctx.db
      .query('stayAddOns')
      .withIndex('by_status', (q) => q.eq('status', 'active'))
      .take(MAX_CATALOGUE_ITEMS);
    const archived = args.includeArchived
      ? await ctx.db
          .query('stayAddOns')
          .withIndex('by_status', (q) => q.eq('status', 'archived'))
          .take(MAX_CATALOGUE_ITEMS)
      : [];
    const items = [...active, ...archived].sort((a, b) => a.createdAt - b.createdAt);
    const rawProperties = await ctx.db.query('properties').take(MAX_CALENDAR_VILLAS);
    const properties = rawProperties
      .filter((property) => property.status !== 'archived')
      .map((property) => ({
        _id: property._id,
        name: property.name,
        slug: property.slug,
        status: property.status,
      }));
    return { items, properties };
  },
});

export const listStayAddOnHistory = adminQuery({
  args: { stayAddOnId: v.id('stayAddOns') },
  handler: async (ctx, { stayAddOnId }) => {
    await requireResortBookingAccess(ctx);
    return await ctx.db
      .query('recordChanges')
      .withIndex('by_entityType_and_entityId_and_recordedAt', (q) =>
        q.eq('entityType', 'stayAddOn').eq('entityId', stayAddOnId),
      )
      .order('desc')
      .take(MAX_HISTORY_ITEMS);
  },
});

export const createStayAddOn = adminMutation({
  args: {
    name: v.string(),
    description: v.string(),
    imageStorageId: v.optional(v.id('_storage')),
    price: v.number(),
    currency: v.optional(v.string()),
    chargeUnit: stayAddOnChargeUnitValidator,
    vatProfile,
    noticeHours: v.optional(v.number()),
    maxScope: stayAddOnMaxScopeValidator,
    maxPerStay: v.optional(v.number()),
    maxByPropertyId: v.optional(maxByPropertyValidator),
    propertyScope: stayAddOnPropertyScopeValidator,
    propertyIds: v.array(v.id('properties')),
    requiresConfirmation: v.boolean(),
    questionPreferences: intakePreferencesValidator,
  },
  returns: v.id('stayAddOns'),
  handler: async (ctx, args) => {
    await requireResortBookingAccess(ctx);
    const validated = await validateFields(ctx, args);
    const photo = args.imageStorageId ? await attachServiceImage(ctx, args.imageStorageId) : {};
    const now = Date.now();
    const id = await ctx.db.insert('stayAddOns', {
      ...validated,
      ...photo,
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    const created = (await ctx.db.get(id))!;
    await appendRecordHistory(ctx, {
      entityType: 'stayAddOn',
      entityId: id,
      actor: ctx.admin.email,
      kind: 'created',
      after: stayAddOnSnapshot(created),
    });
    return id;
  },
});

export const updateStayAddOn = adminMutation({
  args: {
    stayAddOnId: v.id('stayAddOns'),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    imageStorageId: v.optional(v.union(v.id('_storage'), v.null())),
    price: v.optional(v.number()),
    currency: v.optional(v.string()),
    chargeUnit: v.optional(stayAddOnChargeUnitValidator),
    vatProfile: v.optional(vatProfile),
    noticeHours: v.optional(v.number()),
    maxScope: v.optional(stayAddOnMaxScopeValidator),
    maxPerStay: v.optional(v.union(v.number(), v.null())),
    maxByPropertyId: v.optional(v.union(maxByPropertyValidator, v.null())),
    propertyScope: v.optional(stayAddOnPropertyScopeValidator),
    propertyIds: v.optional(v.array(v.id('properties'))),
    requiresConfirmation: v.optional(v.boolean()),
    questionPreferences: v.optional(intakePreferencesValidator),
  },
  returns: v.object({ updated: v.boolean(), revision: v.number() }),
  handler: async (ctx, args) => {
    await requireResortBookingAccess(ctx);
    const existing = await ctx.db.get(args.stayAddOnId);
    if (!existing) {
      refuse('not_found', 'Stay add-on not found.');
    }

    const nextMaxScope = args.maxScope ?? existing.maxScope;
    const nextPropertyScope = args.propertyScope ?? existing.propertyScope;
    const merged = {
      name: args.name ?? existing.name,
      description: args.description ?? existing.description,
      price: args.price ?? existing.price,
      currency: args.currency ?? existing.currency,
      chargeUnit: args.chargeUnit ?? existing.chargeUnit,
      vatProfile: args.vatProfile ?? existing.vatProfile,
      noticeHours: args.noticeHours ?? existing.noticeHours,
      maxScope: nextMaxScope,
      maxPerStay:
        args.maxPerStay === null
          ? undefined
          : args.maxPerStay !== undefined
            ? args.maxPerStay
            : existing.maxPerStay,
      maxByPropertyId:
        args.maxByPropertyId === null
          ? undefined
          : args.maxByPropertyId !== undefined
            ? args.maxByPropertyId
            : existing.maxByPropertyId,
      propertyScope: nextPropertyScope,
      propertyIds: args.propertyIds ?? existing.propertyIds,
      requiresConfirmation: args.requiresConfirmation ?? existing.requiresConfirmation,
      questionPreferences: args.questionPreferences ?? existing.questionPreferences,
    };

    const validated = await validateFields(ctx, merged, new Set(existing.propertyIds));

    let photoPatch: { imageUrl?: string; imageStorageId?: Id<'_storage'> } | null = null;
    if (args.imageStorageId === null) {
      photoPatch = { imageUrl: undefined, imageStorageId: undefined };
    } else if (args.imageStorageId !== undefined && args.imageStorageId !== existing.imageStorageId) {
      photoPatch = await attachServiceImage(ctx, args.imageStorageId);
    }

    const before = stayAddOnSnapshot(existing);
    const nextRevision = (existing.revision ?? 0) + 1;
    const now = Date.now();

    await ctx.db.patch(existing._id, {
      ...validated,
      ...(photoPatch ?? {}),
      revision: nextRevision,
      updatedAt: now,
    });

    if (photoPatch && existing.imageStorageId) {
      await deleteOldPhotoIfPresent(ctx, existing.imageStorageId);
    }

    const updated = (await ctx.db.get(existing._id))!;
    const after = stayAddOnSnapshot(updated);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      await appendRecordHistory(ctx, {
        entityType: 'stayAddOn',
        entityId: existing._id,
        actor: ctx.admin.email,
        kind: 'updated',
        before,
        after,
      });
    }

    return { updated: true, revision: nextRevision };
  },
});

export const archiveStayAddOn = adminMutation({
  args: { stayAddOnId: v.id('stayAddOns') },
  returns: v.object({ archived: v.boolean(), revision: v.number() }),
  handler: async (ctx, { stayAddOnId }) => {
    await requireResortBookingAccess(ctx);
    const existing = await ctx.db.get(stayAddOnId);
    if (!existing) {
      refuse('not_found', 'Stay add-on not found.');
    }
    if (existing.status === 'archived') {
      return { archived: true, revision: existing.revision ?? 0 };
    }

    const before = stayAddOnSnapshot(existing);
    const nextRevision = (existing.revision ?? 0) + 1;
    const now = Date.now();
    await ctx.db.patch(existing._id, {
      status: 'archived',
      archivedAt: now,
      revision: nextRevision,
      updatedAt: now,
    });
    const updated = (await ctx.db.get(existing._id))!;
    await appendRecordHistory(ctx, {
      entityType: 'stayAddOn',
      entityId: existing._id,
      actor: ctx.admin.email,
      kind: 'archived',
      before,
      after: stayAddOnSnapshot(updated),
    });
    return { archived: true, revision: nextRevision };
  },
});

export const restoreStayAddOn = adminMutation({
  args: { stayAddOnId: v.id('stayAddOns') },
  returns: v.object({ restored: v.boolean(), revision: v.number() }),
  handler: async (ctx, { stayAddOnId }) => {
    await requireResortBookingAccess(ctx);
    const existing = await ctx.db.get(stayAddOnId);
    if (!existing) {
      refuse('not_found', 'Stay add-on not found.');
    }
    if (existing.status === 'active') {
      return { restored: true, revision: existing.revision ?? 0 };
    }

    const before = stayAddOnSnapshot(existing);
    const nextRevision = (existing.revision ?? 0) + 1;
    const now = Date.now();
    await ctx.db.patch(existing._id, {
      status: 'active',
      archivedAt: undefined,
      revision: nextRevision,
      updatedAt: now,
    });
    const updated = (await ctx.db.get(existing._id))!;
    await appendRecordHistory(ctx, {
      entityType: 'stayAddOn',
      entityId: existing._id,
      actor: ctx.admin.email,
      kind: 'restored',
      before,
      after: stayAddOnSnapshot(updated),
    });
    return { restored: true, revision: nextRevision };
  },
});
