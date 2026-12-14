// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { MAX_PRICE } from '../shared/orderMath';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const START = Date.parse('2026-12-14T04:00:00Z');
let now = START;

beforeEach(() => {
  now = START;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const resortBranchId = await t.run((ctx) => seedTestBranch(ctx));
  const phuketBranchId = await t.run((ctx) => seedTestBranch(ctx, 'phuket'));

  async function asStaff(role: 'manager' | 'cashier', email: string, branchIds: Id<'branches'>[]) {
    const tokenIdentifier = `issuer|${email}`;
    await t.run(async (ctx) => {
      await ctx.db.insert('staffGrants', {
        role,
        email,
        tokenIdentifier,
        branchIds,
        createdAt: now,
        updatedAt: now,
        updatedByEmail: 'owner@example.com',
      });
    });
    return t.withIdentity({ emailVerified: true, email, tokenIdentifier });
  }

  const resortManager = await asStaff('manager', 'manager@example.com', [resortBranchId]);
  const otherBranchManager = await asStaff('manager', 'phuket-manager@example.com', [phuketBranchId]);
  const cashier = await asStaff('cashier', 'cashier@example.com', [resortBranchId]);

  const poolVillaId = await t.run((ctx) =>
    ctx.db.insert('properties', {
      slug: 'pool-villa',
      name: 'Pool Villa',
      tagline: '',
      description: '',
      pricePerNight: 1_200_000,
      currency: 'THB',
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 120,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'active',
    }),
  );

  const gardenVillaId = await t.run((ctx) =>
    ctx.db.insert('properties', {
      slug: 'garden-villa',
      name: 'Garden Villa',
      tagline: '',
      description: '',
      pricePerNight: 800_000,
      currency: 'THB',
      maxGuests: 2,
      bedrooms: 1,
      bathrooms: 1,
      area: 80,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'active',
    }),
  );

  const archivedVillaId = await t.run((ctx) =>
    ctx.db.insert('properties', {
      slug: 'old-villa',
      name: 'Old Villa',
      tagline: '',
      description: '',
      pricePerNight: 700_000,
      currency: 'THB',
      maxGuests: 2,
      bedrooms: 1,
      bathrooms: 1,
      area: 70,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'archived',
    }),
  );

  async function seedPendingPhoto(content: string): Promise<Id<'_storage'>> {
    return await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([content], { type: 'image/webp' }));
      await ctx.db.insert('staffAvatarUploads', { storageId, createdAt: now });
      return storageId;
    });
  }

  const validInput = {
    name: 'Celebration set',
    description: 'Flowers, balloons and a small cake.',
    price: 250_000,
    chargeUnit: 'per_stay' as const,
    vatProfile: 'standard' as const,
    noticeHours: 48,
    limit: { kind: 'per_stay' as const, max: 1 },
    propertyScope: 'all' as const,
    propertyIds: [] as Id<'properties'>[],
    requiresConfirmation: true,
    questionPreferences: { menu: 'required' as const },
  };

  return {
    t,
    owner,
    resortManager,
    otherBranchManager,
    cashier,
    poolVillaId,
    gardenVillaId,
    archivedVillaId,
    seedPendingPhoto,
    validInput,
  };
}

describe('stayAddOns catalogue endpoints', () => {
  it('allows owner and resort manager, and refuses unauthenticated, cashier, and non-resort manager', async () => {
    const { t, owner, resortManager, otherBranchManager, cashier, validInput } = await setup();

    await expect(t.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow('Not authenticated');
    await expect(t.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow('Not authenticated');

    await expect(cashier.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow('Not authorized');
    await expect(cashier.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow(
      'Not authorized',
    );

    await expect(otherBranchManager.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow(
      'Resort desk booking access is required.',
    );
    await expect(otherBranchManager.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow(
      'Resort desk booking access is required.',
    );

    const ownerId = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, validInput);
    expect(ownerId).toBeTruthy();

    const managerList = await resortManager.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
    expect(managerList.items).toHaveLength(1);
    expect(managerList.items[0]).toMatchObject({
      name: 'Celebration set',
      currency: 'THB',
      revision: 1,
      limit: { kind: 'per_stay', max: 1 },
    });
    // Archived properties not referenced by any add-on are excluded from the picker list.
    expect(managerList.properties.map((p) => ({ name: p.name, archived: p.archived }))).toEqual([
      { name: 'Pool Villa', archived: false },
      { name: 'Garden Villa', archived: false },
    ]);

    await resortManager.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: ownerId,
      expectedRevision: 1,
      price: 280_000,
    });
    const history = await resortManager.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: ownerId });
    expect(history).toHaveLength(2);
    expect(history[0].actor).toBe('manager@example.com');

    await expect(
      cashier.mutation(api.bookings.stayAddOns.archiveStayAddOn, { stayAddOnId: ownerId }),
    ).rejects.toThrow('Not authorized');
    await expect(
      otherBranchManager.mutation(api.bookings.stayAddOns.archiveStayAddOn, { stayAddOnId: ownerId }),
    ).rejects.toThrow('Resort desk booking access is required.');
    await expect(
      cashier.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: ownerId }),
    ).rejects.toThrow('Not authorized');
  });

  it('creates, updates, switches limit kinds cleanly, archives without deleting, restores, and records history', async () => {
    const { t, owner, poolVillaId, validInput } = await setup();

    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      vatProfile: 'exempt',
      chargeUnit: 'per_guest_per_morning',
      price: 0, // Zero price is explicitly allowed.
    });

    const created = await t.run((ctx) => ctx.db.get(id));
    expect(created).toMatchObject({
      name: 'Celebration set',
      price: 0,
      currency: 'THB',
      chargeUnit: 'per_guest_per_morning',
      vatProfile: 'exempt',
      noticeHours: 48,
      limit: { kind: 'per_stay', max: 1 },
      propertyScope: 'all',
      propertyIds: [],
      requiresConfirmation: true,
      questionPreferences: { menu: 'required' },
      status: 'active',
      revision: 1,
    });

    // Switch limit kind: per_stay -> per_property -> none -> per_stay.
    now += 1000;
    const r2 = await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 1,
      limit: { kind: 'per_property', byPropertyId: { [poolVillaId]: 2 } },
      vatProfile: 'standard',
      noticeHours: 24,
      requiresConfirmation: false,
      questionPreferences: { menu: 'off', diners: 'optional', setting: 'required' },
    });
    expect(r2).toEqual({ updated: true, revision: 2 });
    expect((await t.run((ctx) => ctx.db.get(id)))?.limit).toEqual({
      kind: 'per_property',
      byPropertyId: { [poolVillaId]: 2 },
    });

    now += 1000;
    const r3 = await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 2,
      limit: { kind: 'none' },
    });
    expect(r3).toEqual({ updated: true, revision: 3 });
    expect((await t.run((ctx) => ctx.db.get(id)))?.limit).toEqual({ kind: 'none' });

    // Archive and verify double archive is idempotent with no duplicate history or revision bump.
    now += 1000;
    const arch1 = await owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 3,
    });
    expect(arch1).toEqual({ archived: true, revision: 4 });
    const archived = await t.run((ctx) => ctx.db.get(id));
    expect(archived?.status).toBe('archived');
    expect(archived?.archivedAt).toBe(now);

    now += 1000;
    const arch2 = await owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 4,
    });
    expect(arch2).toEqual({ archived: true, revision: 4 });

    // Refuses editing archived items.
    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 4,
        name: 'Edited while archived',
      }),
    ).rejects.toThrow('Restore this stay add-on before editing it.');

    const activeOnly = await owner.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: false });
    expect(activeOnly.items).toHaveLength(0);
    const withArchived = await owner.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
    expect(withArchived.items).toHaveLength(1);

    // Restore and verify double restore is idempotent with no duplicate history or revision bump.
    now += 1000;
    const rest1 = await owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 4,
    });
    expect(rest1).toEqual({ restored: true, revision: 5 });
    const restored = await t.run((ctx) => ctx.db.get(id));
    expect(restored?.status).toBe('active');
    expect(restored?.archivedAt).toBeUndefined();

    now += 1000;
    const rest2 = await owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 5,
    });
    expect(rest2).toEqual({ restored: true, revision: 5 });

    const history = await owner.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: id });
    expect(history.map((entry) => entry.kind)).toEqual(['restored', 'archived', 'updated', 'updated', 'created']);
    const rawHistory = await t.run((ctx) =>
      ctx.db
        .query('recordChanges')
        .withIndex('by_entityType_and_entityId_and_recordedAt', (q) =>
          q.eq('entityType', 'stayAddOn').eq('entityId', id),
        )
        .collect(),
    );
    expect(rawHistory).toHaveLength(5);
  });

  it('enforces optimistic concurrency with expectedRevision on update, archive, and restore', async () => {
    const { owner, validInput } = await setup();

    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, validInput);
    await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 1,
      name: 'Updated name',
    });

    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 1,
        price: 300_000,
      }),
    ).rejects.toMatchObject({
      data: {
        code: 'stale',
        message: 'Someone else updated this stay add-on. Reloaded the latest values.',
      },
    });

    await expect(
      owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({
      data: {
        code: 'stale',
        message: 'Someone else updated this stay add-on. Reloaded the latest values.',
      },
    });

    await owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 2,
    });

    await expect(
      owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 2,
      }),
    ).rejects.toMatchObject({
      data: {
        code: 'stale',
        message: 'Someone else updated this stay add-on. Reloaded the latest values.',
      },
    });
  });

  it('returns early on no-op updates without bumping revision, updatedAt, or writing history', async () => {
    const { t, owner, validInput } = await setup();

    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, validInput);
    const createdAt = now;

    now += 5000;
    const res = await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 1,
      name: '  Celebration set  ',
      description: 'Flowers, balloons and a small cake.  ',
      price: 250_000,
      imageStorageId: null, // No photo existed -> also a no-op.
    });
    expect(res).toEqual({ updated: false, revision: 1 });

    const doc = await t.run((ctx) => ctx.db.get(id));
    expect(doc?.revision).toBe(1);
    expect(doc?.updatedAt).toBe(createdAt);

    const history = await owner.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: id });
    expect(history).toHaveLength(1);
    expect(history[0].kind).toBe('created');
  });

  it('deletes old storage files and writes history entries when replacing or removing photos', async () => {
    const { t, owner, seedPendingPhoto, validInput } = await setup();

    const photo1 = await seedPendingPhoto('photo-one');
    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      imageStorageId: photo1,
    });

    expect(await t.run((ctx) => ctx.db.system.get(photo1))).not.toBeNull();

    // Replace photo1 with photo2 -> old file deleted AND history recorded even though both had a photo.
    now += 1000;
    const photo2 = await seedPendingPhoto('photo-two');
    await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 1,
      imageStorageId: photo2,
    });

    expect(await t.run((ctx) => ctx.db.system.get(photo1))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get(photo2))).not.toBeNull();

    // Remove photo2 -> file deleted and history recorded.
    now += 1000;
    await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      expectedRevision: 2,
      imageStorageId: null,
    });

    expect(await t.run((ctx) => ctx.db.system.get(photo2))).toBeNull();

    const history = await owner.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: id });
    expect(history.map((e) => e.kind)).toEqual(['updated', 'updated', 'created']);
    expect(history[1].before).toMatchObject({ imageStorageId: photo1 });
    expect(history[1].after).toMatchObject({ imageStorageId: photo2 });
    expect(history[0].before).toMatchObject({ imageStorageId: photo2 });
    expect(history[0].after).toMatchObject({ imageStorageId: null });
  });

  it('keeps villas archived after selection valid on unrelated edits and resolves their names with archived: true', async () => {
    const { t, owner, poolVillaId, gardenVillaId, archivedVillaId, validInput } = await setup();

    // Create with poolVillaId selected + per-property limit.
    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      propertyScope: 'selected',
      propertyIds: [poolVillaId, gardenVillaId],
      limit: { kind: 'per_property', byPropertyId: { [poolVillaId]: 2 } },
    });

    // Archive poolVillaId later.
    await t.run(async (ctx) => {
      await ctx.db.patch(poolVillaId, { status: 'archived' });
    });

    // Unrelated edit succeeds even though poolVillaId is now archived.
    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 1,
        price: 300_000,
      }),
    ).resolves.toEqual({ updated: true, revision: 2 });

    // Trying to add a DIFFERENT archived villa is still refused.
    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: id,
        expectedRevision: 2,
        propertyIds: [poolVillaId, gardenVillaId, archivedVillaId],
      }),
    ).rejects.toThrow('Villa "Old Villa" is archived and cannot be added.');

    // listStayAddOns resolves poolVillaId with archived: true, while excluding unreferenced archivedVillaId.
    const listed = await owner.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
    expect(listed.properties.find((p) => p._id === poolVillaId)).toMatchObject({
      name: 'Pool Villa',
      archived: true,
    });
    expect(listed.properties.find((p) => p._id === gardenVillaId)).toMatchObject({
      name: 'Garden Villa',
      archived: false,
    });
    expect(listed.properties.find((p) => p._id === archivedVillaId)).toBeUndefined();
  });

  it('refuses unknown custom question keys and validates all catalogue fields with specific errors', async () => {
    const { owner, poolVillaId, gardenVillaId, archivedVillaId, validInput } = await setup();

    // D5: only approved stay add-on catalogue keys are accepted.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        questionPreferences: { customFreeform: 'required' },
      }),
    ).rejects.toThrow('Choose questions from the approved catalog.');

    // Blank name and invalid prices (negative, fractional, > MAX_PRICE).
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, name: '   ' }),
    ).rejects.toThrow('Enter a name of 1–120 characters.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, price: -100 }),
    ).rejects.toThrow('Price must be zero or more');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, price: 123.45 }),
    ).rejects.toThrow('Price must be zero or more');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, price: MAX_PRICE + 1 }),
    ).rejects.toThrow('Amounts are at most 1,000,000');

    // Invalid notice window.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, noticeHours: 10 }),
    ).rejects.toThrow('Choose a notice window of 12, 24, 48 or 72 hours.');

    // Selected villas validation.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [],
      }),
    ).rejects.toThrow('Choose at least one villa when limiting to selected villas.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [archivedVillaId],
      }),
    ).rejects.toThrow('Villa "Old Villa" is archived and cannot be added.');

    // Tagged-union limit validation.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        limit: { kind: 'per_stay', max: 0 },
      }),
    ).rejects.toThrow('Maximum per stay must be a whole number between 1 and 99.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        limit: { kind: 'per_stay', max: 100 },
      }),
    ).rejects.toThrow('Maximum per stay must be a whole number between 1 and 99.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        limit: { kind: 'per_property', byPropertyId: {} },
      }),
    ).rejects.toThrow('Enter a maximum for at least one villa.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        limit: { kind: 'per_property', byPropertyId: { [poolVillaId]: 0 } },
      }),
    ).rejects.toThrow('Maximum for Pool Villa must be a whole number between 1 and 99.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'all',
        limit: { kind: 'per_property', byPropertyId: { [archivedVillaId]: 1 } },
      }),
    ).rejects.toThrow('Villa "Old Villa" is archived and cannot be added.');
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [poolVillaId],
        limit: { kind: 'per_property', byPropertyId: { [gardenVillaId]: 2 } },
      }),
    ).rejects.toThrow('Villa "Garden Villa" is not included in the selected villas.');

    // Valid per-property max on selected villas succeeds.
    const extraBedId = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      name: 'Extra bed',
      chargeUnit: 'per_night',
      propertyScope: 'selected',
      propertyIds: [poolVillaId, gardenVillaId],
      limit: { kind: 'per_property', byPropertyId: { [poolVillaId]: 1, [gardenVillaId]: 2 } },
      questionPreferences: {},
    });
    expect(extraBedId).toBeTruthy();

    // Reject unknown question key on update as well.
    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: extraBedId,
        expectedRevision: 1,
        questionPreferences: { flightNumber: 'optional' },
      }),
    ).rejects.toThrow('Choose questions from the approved catalog.');
  });

  it('enforces the 200 active stay add-ons cap on create and restore', async () => {
    const { t, owner, validInput } = await setup();

    // Seed 200 active items + 1 archived item directly to test the cap quickly.
    const { firstActiveId, archivedId } = await t.run(async (ctx) => {
      let firstId!: Id<'stayAddOns'>;
      for (let i = 0; i < 200; i++) {
        const id = await ctx.db.insert('stayAddOns', {
          name: `Add-on ${i + 1}`,
          description: '',
          price: 10_000,
          currency: 'THB',
          chargeUnit: 'per_stay',
          vatProfile: 'standard',
          noticeHours: 24,
          limit: { kind: 'none' },
          propertyScope: 'all',
          propertyIds: [],
          requiresConfirmation: false,
          questionPreferences: {},
          status: 'active',
          revision: 1,
          createdAt: now + i,
          updatedAt: now + i,
        });
        if (i === 0) firstId = id;
      }
      const archId = await ctx.db.insert('stayAddOns', {
        name: 'Archived add-on',
        description: '',
        price: 10_000,
        currency: 'THB',
        chargeUnit: 'per_stay',
        vatProfile: 'standard',
        noticeHours: 24,
        limit: { kind: 'none' },
        propertyScope: 'all',
        propertyIds: [],
        requiresConfirmation: false,
        questionPreferences: {},
        status: 'archived',
        archivedAt: now,
        revision: 1,
        createdAt: now + 300,
        updatedAt: now + 300,
      });
      return { firstActiveId: firstId, archivedId: archId };
    });

    await expect(owner.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow(
      'Maximum of 200 active stay add-ons reached. Archive an unused add-on first.',
    );

    await expect(
      owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, {
        stayAddOnId: archivedId,
        expectedRevision: 1,
      }),
    ).rejects.toThrow(
      'Maximum of 200 active stay add-ons reached. Archive an unused add-on first.',
    );

    // Archiving one active item frees a slot so restore succeeds.
    await owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, {
      stayAddOnId: firstActiveId,
      expectedRevision: 1,
    });
    await expect(
      owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, {
        stayAddOnId: archivedId,
        expectedRevision: 1,
      }),
    ).resolves.toEqual({ restored: true, revision: 2 });
  });
});
