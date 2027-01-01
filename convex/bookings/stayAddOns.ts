import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { adminMutation, adminQuery, canAccessResortDesk, internalQuery } from '../auth/model';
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
  STAY_ADD_ON_CHARGE_UNIT_LABELS,
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_MAX_LIMIT,
  STAY_ADD_ON_NAME_MAX,
  stayAddOnMaxForProperty,
  stayAddOnChargeUnitValidator,
  stayAddOnLimitValidator,
  stayAddOnPropertyScopeValidator,
  stayAddOnStatusValidator,
  type StayAddOnChargeUnit,
  type StayAddOnLimit,
  type StayAddOnPropertyScope,
} from '../shared/stayAddOns';
import { MAX_CALENDAR_VILLAS } from './private/stays';

const MAX_CATALOGUE_ITEMS = 200;
const MAX_HISTORY_ITEMS = 50;

const STALE_MESSAGE = 'Someone else updated this stay add-on. Reloaded the latest values.';

const stayAddOnViewValidator = v.object({
  _id: v.id('stayAddOns'),
  name: v.string(),
  description: v.string(),
  imageUrl: v.optional(v.string()),
  price: v.number(),
  currency: v.literal('THB'),
  chargeUnit: stayAddOnChargeUnitValidator,
  vatProfile,
  noticeHours: v.number(),
  limit: stayAddOnLimitValidator,
  propertyScope: stayAddOnPropertyScopeValidator,
  propertyIds: v.array(v.id('properties')),
  requiresConfirmation: v.boolean(),
  questionPreferences: intakePreferencesValidator,
  status: stayAddOnStatusValidator,
  archivedAt: v.optional(v.number()),
  revision: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});

const cataloguePropertyViewValidator = v.object({
  _id: v.id('properties'),
  name: v.string(),
  slug: v.string(),
  status: v.union(v.literal('active'), v.literal('draft'), v.literal('archived')),
  archived: v.boolean(),
});

const stayAddOnHistoryEntryValidator = v.object({
  _id: v.id('recordChanges'),
  recordedAt: v.number(),
  effectiveAt: v.number(),
  actor: v.string(),
  kind: v.string(),
  before: v.optional(v.any()),
  after: v.optional(v.any()),
});

type ValidatedAddOnFields = {
  name: string;
  description: string;
  price: number;
  currency: 'THB';
  chargeUnit: StayAddOnChargeUnit;
  vatProfile: Infer<typeof vatProfile>;
  noticeHours: number;
  limit: StayAddOnLimit;
  propertyScope: StayAddOnPropertyScope;
  propertyIds: Id<'properties'>[];
  requiresConfirmation: boolean;
  questionPreferences: Record<string, 'off' | 'optional' | 'required'>;
};

type ExistingPropertyReferences = {
  propertyIds: ReadonlySet<Id<'properties'>>;
  limitPropertyIds: ReadonlySet<Id<'properties'>>;
};

async function requireResortBookingAccess(
  ctx: QueryCtx & { operationsAccess?: Parameters<typeof canAccessResortDesk>[0]['operationsAccess'] },
) {
  if (!(await canAccessResortDesk(ctx, 'bookings'))) {
    refuse('not_authorized', 'Resort desk booking access is required.');
  }
}

function assertExpectedRevision(existing: Doc<'stayAddOns'>, expectedRevision: number | undefined) {
  if (expectedRevision !== undefined && expectedRevision !== existing.revision) {
    refuse('stale', STALE_MESSAGE, {
      expectedRevision,
      currentRevision: existing.revision,
    });
  }
}

async function assertActiveCatalogueCapacity(ctx: MutationCtx) {
  const active = await ctx.db
    .query('stayAddOns')
    .withIndex('by_status', (q) => q.eq('status', 'active'))
    .take(MAX_CATALOGUE_ITEMS);
  if (active.length >= MAX_CATALOGUE_ITEMS) {
    refuse(
      'refused',
      `Maximum of ${MAX_CATALOGUE_ITEMS} active stay add-ons reached. Archive an unused add-on first.`,
    );
  }
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeLimit(limit: StayAddOnLimit): StayAddOnLimit {
  if (limit.kind === 'per_property') {
    return {
      kind: 'per_property',
      byPropertyId: sortRecord(limit.byPropertyId) as Record<Id<'properties'>, number>,
    };
  }
  return limit;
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

function existingPropertyRefs(existing: Doc<'stayAddOns'>): ExistingPropertyReferences {
  const limitPropertyIds =
    existing.limit.kind === 'per_property'
      ? new Set(Object.keys(existing.limit.byPropertyId) as Id<'properties'>[])
      : new Set<Id<'properties'>>();
  return {
    propertyIds: new Set(existing.propertyIds),
    limitPropertyIds,
  };
}

async function validateFields(
  ctx: MutationCtx,
  input: {
    name: string;
    description: string;
    price: number;
    chargeUnit: StayAddOnChargeUnit;
    vatProfile: Infer<typeof vatProfile>;
    noticeHours?: number;
    limit: StayAddOnLimit;
    propertyScope: StayAddOnPropertyScope;
    propertyIds: Id<'properties'>[];
    requiresConfirmation: boolean;
    questionPreferences: Record<string, 'off' | 'optional' | 'required'>;
  },
  existingRefs?: ExistingPropertyReferences,
): Promise<ValidatedAddOnFields> {
  const name = cleanName(input.name);
  const description = cleanDescription(input.description);
  assertPrice(input.price);
  const noticeHours = cleanNoticeHours(input.noticeHours);
  const questionPreferences = sortRecord(
    changedIntakePreferences(
      stayAddOnQuestionCatalog,
      stayAddOnQuestionBaseline,
      input.questionPreferences,
    ),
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
      if (property.status === 'archived' && !existingRefs?.propertyIds.has(propertyId)) {
        refuse('refused', `Villa "${property.name}" is archived and cannot be added.`);
      }
      propertyIds.push(propertyId);
    }
  }

  // Validate tagged-union limit.
  let limit: StayAddOnLimit;
  if (input.limit.kind === 'none') {
    limit = { kind: 'none' };
  } else if (input.limit.kind === 'per_stay') {
    limit = {
      kind: 'per_stay',
      max: assertLimitInteger(input.limit.max, 'Maximum per stay'),
    };
  } else {
    const entries = Object.entries(input.limit.byPropertyId) as Array<[Id<'properties'>, number]>;
    if (entries.length === 0) {
      refuse('refused', 'Enter a maximum for at least one villa.');
    }
    const allowedSet = input.propertyScope === 'selected' ? new Set(propertyIds) : null;
    const normalized: Record<Id<'properties'>, number> = {};
    for (const [propertyId, rawMax] of entries.sort(([a], [b]) => a.localeCompare(b))) {
      const property = await ctx.db.get(propertyId);
      if (!property) {
        refuse('refused', 'Maximum references a villa that was not found.');
      }
      if (allowedSet && !allowedSet.has(propertyId)) {
        refuse('refused', `Villa "${property.name}" is not included in the selected villas.`);
      }
      const alreadyAllowed =
        existingRefs?.limitPropertyIds.has(propertyId) ||
        (input.propertyScope === 'selected' && existingRefs?.propertyIds.has(propertyId));
      if (property.status === 'archived' && !alreadyAllowed) {
        refuse('refused', `Villa "${property.name}" is archived and cannot be added.`);
      }
      normalized[propertyId] = assertLimitInteger(rawMax, `Maximum for ${property.name}`);
    }
    limit = { kind: 'per_property', byPropertyId: normalized };
  }

  return {
    name,
    description,
    price: input.price,
    currency: DEFAULT_STAY_ADD_ON_CURRENCY,
    chargeUnit: input.chargeUnit,
    vatProfile: input.vatProfile,
    noticeHours,
    limit,
    propertyScope: input.propertyScope,
    propertyIds,
    requiresConfirmation: input.requiresConfirmation,
    questionPreferences,
  };
}

function projectStayAddOn(doc: Doc<'stayAddOns'>) {
  return {
    _id: doc._id,
    name: doc.name,
    description: doc.description,
    ...(doc.imageUrl !== undefined ? { imageUrl: doc.imageUrl } : {}),
    price: doc.price,
    currency: doc.currency,
    chargeUnit: doc.chargeUnit,
    vatProfile: doc.vatProfile,
    noticeHours: doc.noticeHours,
    limit: doc.limit,
    propertyScope: doc.propertyScope,
    propertyIds: doc.propertyIds,
    requiresConfirmation: doc.requiresConfirmation,
    questionPreferences: doc.questionPreferences,
    status: doc.status,
    ...(doc.archivedAt !== undefined ? { archivedAt: doc.archivedAt } : {}),
    revision: doc.revision,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function stayAddOnSnapshot(
  doc: Pick<
    Doc<'stayAddOns'>,
    | 'name'
    | 'description'
    | 'imageStorageId'
    | 'price'
    | 'currency'
    | 'chargeUnit'
    | 'vatProfile'
    | 'noticeHours'
    | 'limit'
    | 'propertyScope'
    | 'propertyIds'
    | 'requiresConfirmation'
    | 'questionPreferences'
    | 'status'
  >,
) {
  return {
    name: doc.name,
    description: doc.description,
    imageStorageId: doc.imageStorageId ?? null,
    price: doc.price,
    currency: doc.currency,
    chargeUnit: doc.chargeUnit,
    vatProfile: doc.vatProfile,
    noticeHours: doc.noticeHours,
    limit: normalizeLimit(doc.limit),
    propertyScope: doc.propertyScope,
    propertyIds: doc.propertyIds,
    requiresConfirmation: doc.requiresConfirmation,
    questionPreferences: sortRecord(doc.questionPreferences),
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
  // Front desk sells them with a stay.
  right: ['operations', 'bookings'],
  args: { includeArchived: v.optional(v.boolean()) },
  returns: v.object({
    items: v.array(stayAddOnViewValidator),
    properties: v.array(cataloguePropertyViewValidator),
  }),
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
    const items = [...active, ...archived]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(projectStayAddOn);

    const activeProperties = await ctx.db
      .query('properties')
      .withIndex('by_status', (q) => q.eq('status', 'active'))
      .take(MAX_CALENDAR_VILLAS);

    const propertiesById = new Map<Id<'properties'>, Infer<typeof cataloguePropertyViewValidator>>();
    for (const property of activeProperties) {
      propertiesById.set(property._id, {
        _id: property._id,
        name: property.name,
        slug: property.slug,
        status: property.status,
        archived: false,
      });
    }

    // Resolve any archived (or non-active) villas still referenced by stay add-ons so summaries/history
    // display their name + "(archived)" rather than falling back to "Villa" or a raw ID.
    const referencedIds = new Set<Id<'properties'>>();
    for (const item of items) {
      for (const propertyId of item.propertyIds) referencedIds.add(propertyId);
      if (item.limit.kind === 'per_property') {
        for (const propertyId of Object.keys(item.limit.byPropertyId) as Id<'properties'>[]) {
          referencedIds.add(propertyId);
        }
      }
    }
    for (const propertyId of referencedIds) {
      if (propertiesById.has(propertyId)) continue;
      const property = await ctx.db.get(propertyId);
      if (!property) continue;
      propertiesById.set(property._id, {
        _id: property._id,
        name: property.name,
        slug: property.slug,
        status: property.status,
        archived: property.status === 'archived',
      });
    }

    return { items, properties: [...propertiesById.values()] };
  },
});

export const listStayAddOnHistory = adminQuery({
  args: { stayAddOnId: v.id('stayAddOns') },
  returns: v.array(stayAddOnHistoryEntryValidator),
  handler: async (ctx, { stayAddOnId }) => {
    await requireResortBookingAccess(ctx);
    const entries = await ctx.db
      .query('recordChanges')
      .withIndex('by_entityType_and_entityId_and_recordedAt', (q) =>
        q.eq('entityType', 'stayAddOn').eq('entityId', stayAddOnId),
      )
      .order('desc')
      .take(MAX_HISTORY_ITEMS);
    return entries.map((entry) => ({
      _id: entry._id,
      recordedAt: entry.recordedAt,
      effectiveAt: entry.effectiveAt,
      actor: entry.actor,
      kind: entry.kind,
      ...(entry.before !== undefined ? { before: entry.before } : {}),
      ...(entry.after !== undefined ? { after: entry.after } : {}),
    }));
  },
});

export const createStayAddOn = adminMutation({
  args: {
    name: v.string(),
    description: v.string(),
    imageStorageId: v.optional(v.id('_storage')),
    price: v.number(),
    chargeUnit: stayAddOnChargeUnitValidator,
    vatProfile,
    noticeHours: v.optional(v.number()),
    limit: stayAddOnLimitValidator,
    propertyScope: stayAddOnPropertyScopeValidator,
    propertyIds: v.array(v.id('properties')),
    requiresConfirmation: v.boolean(),
    questionPreferences: intakePreferencesValidator,
  },
  returns: v.id('stayAddOns'),
  handler: async (ctx, args) => {
    await requireResortBookingAccess(ctx);
    await assertActiveCatalogueCapacity(ctx);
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
    expectedRevision: v.optional(v.number()),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    imageStorageId: v.optional(v.union(v.id('_storage'), v.null())),
    price: v.optional(v.number()),
    chargeUnit: v.optional(stayAddOnChargeUnitValidator),
    vatProfile: v.optional(vatProfile),
    noticeHours: v.optional(v.number()),
    limit: v.optional(stayAddOnLimitValidator),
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
    assertExpectedRevision(existing, args.expectedRevision);
    if (existing.status === 'archived') {
      refuse('refused', 'Restore this stay add-on before editing it.');
    }

    const merged = {
      name: args.name ?? existing.name,
      description: args.description ?? existing.description,
      price: args.price ?? existing.price,
      chargeUnit: args.chargeUnit ?? existing.chargeUnit,
      vatProfile: args.vatProfile ?? existing.vatProfile,
      noticeHours: args.noticeHours ?? existing.noticeHours,
      limit: args.limit ?? existing.limit,
      propertyScope: args.propertyScope ?? existing.propertyScope,
      propertyIds: args.propertyIds ?? existing.propertyIds,
      requiresConfirmation: args.requiresConfirmation ?? existing.requiresConfirmation,
      questionPreferences: args.questionPreferences ?? existing.questionPreferences,
    };

    const validated = await validateFields(ctx, merged, existingPropertyRefs(existing));

    let photoPatch: { imageUrl?: string; imageStorageId?: Id<'_storage'> } | null = null;
    if (args.imageStorageId === null) {
      if (existing.imageStorageId !== undefined || existing.imageUrl !== undefined) {
        photoPatch = { imageUrl: undefined, imageStorageId: undefined };
      }
    } else if (args.imageStorageId !== undefined && args.imageStorageId !== existing.imageStorageId) {
      photoPatch = await attachServiceImage(ctx, args.imageStorageId);
    }

    const before = stayAddOnSnapshot(existing);
    const nextSnapshot = stayAddOnSnapshot({
      ...validated,
      imageStorageId: photoPatch ? photoPatch.imageStorageId : existing.imageStorageId,
      status: existing.status,
    });
    if (photoPatch === null && JSON.stringify(before) === JSON.stringify(nextSnapshot)) {
      return { updated: false, revision: existing.revision };
    }

    const nextRevision = existing.revision + 1;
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
    await appendRecordHistory(ctx, {
      entityType: 'stayAddOn',
      entityId: existing._id,
      actor: ctx.admin.email,
      kind: 'updated',
      before,
      after,
    });

    return { updated: true, revision: nextRevision };
  },
});

export const archiveStayAddOn = adminMutation({
  args: {
    stayAddOnId: v.id('stayAddOns'),
    expectedRevision: v.optional(v.number()),
  },
  returns: v.object({ archived: v.boolean(), revision: v.number() }),
  handler: async (ctx, { stayAddOnId, expectedRevision }) => {
    await requireResortBookingAccess(ctx);
    const existing = await ctx.db.get(stayAddOnId);
    if (!existing) {
      refuse('not_found', 'Stay add-on not found.');
    }
    assertExpectedRevision(existing, expectedRevision);
    if (existing.status === 'archived') {
      return { archived: true, revision: existing.revision };
    }

    const before = stayAddOnSnapshot(existing);
    const nextRevision = existing.revision + 1;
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
  args: {
    stayAddOnId: v.id('stayAddOns'),
    expectedRevision: v.optional(v.number()),
  },
  returns: v.object({ restored: v.boolean(), revision: v.number() }),
  handler: async (ctx, { stayAddOnId, expectedRevision }) => {
    await requireResortBookingAccess(ctx);
    const existing = await ctx.db.get(stayAddOnId);
    if (!existing) {
      refuse('not_found', 'Stay add-on not found.');
    }
    assertExpectedRevision(existing, expectedRevision);
    if (existing.status === 'active') {
      return { restored: true, revision: existing.revision };
    }

    await assertActiveCatalogueCapacity(ctx);

    const before = stayAddOnSnapshot(existing);
    const nextRevision = existing.revision + 1;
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

/**
 * Active stay add-ons for the concierge, guest-safe fields only (no VAT, questions, history or stock).
 * With a villa, only what that villa is offered; without one, `propertyIds` says which villas each
 * selected-scope add-on belongs to (null for every villa).
 */
export const listForChat = internalQuery({
  args: { propertyId: v.optional(v.id('properties')) },
  returns: v.array(v.object({
    name: v.string(),
    description: v.string(),
    price: v.number(),
    currency: v.literal('THB'),
    chargeUnit: v.string(),
    noticeHours: v.number(),
    requiresConfirmation: v.boolean(),
    propertyIds: v.union(v.null(), v.array(v.id('properties'))),
    maxPerStay: v.optional(v.number()),
  })),
  handler: async (ctx, { propertyId }) => {
    const active = await ctx.db
      .query('stayAddOns')
      .withIndex('by_status', (q) => q.eq('status', 'active'))
      .take(MAX_CATALOGUE_ITEMS);
    return active.flatMap((doc) => {
      const max = stayAddOnMaxForProperty(doc, propertyId);
      if (max === 0) return [];
      return [{
        name: doc.name,
        description: doc.description,
        price: doc.price,
        currency: doc.currency,
        chargeUnit: STAY_ADD_ON_CHARGE_UNIT_LABELS[doc.chargeUnit],
        noticeHours: doc.noticeHours,
        requiresConfirmation: doc.requiresConfirmation,
        propertyIds: doc.propertyScope === 'selected' ? doc.propertyIds : null,
        ...(max === null ? {} : { maxPerStay: max }),
      }];
    });
  },
});
