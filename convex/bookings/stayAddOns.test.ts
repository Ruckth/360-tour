// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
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

  const validInput = {
    name: 'Celebration set',
    description: 'Flowers, balloons and a small cake.',
    price: 250_000,
    chargeUnit: 'per_stay' as const,
    vatProfile: 'standard' as const,
    noticeHours: 48,
    maxScope: 'per_stay' as const,
    maxPerStay: 1,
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
    validInput,
  };
}

describe('stayAddOns catalogue endpoints', () => {
  it('allows owner and resort manager, and refuses unauthenticated, cashier, and non-resort manager', async () => {
    const { t, owner, resortManager, otherBranchManager, cashier, validInput } = await setup();

    await expect(t.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow();
    await expect(t.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow();

    await expect(cashier.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow();
    await expect(cashier.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow();

    await expect(otherBranchManager.query(api.bookings.stayAddOns.listStayAddOns, {})).rejects.toThrow();
    await expect(otherBranchManager.mutation(api.bookings.stayAddOns.createStayAddOn, validInput)).rejects.toThrow();

    const ownerId = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, validInput);
    expect(ownerId).toBeTruthy();

    const managerList = await resortManager.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
    expect(managerList.items).toHaveLength(1);
    expect(managerList.items[0].name).toBe('Celebration set');
    // Archived properties are excluded from the picker list.
    expect(managerList.properties.map((p) => p.name)).toEqual(['Pool Villa', 'Garden Villa']);

    await resortManager.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: ownerId,
      price: 280_000,
    });
    const history = await resortManager.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: ownerId });
    expect(history).toHaveLength(2);
    expect(history[0].actor).toBe('manager@example.com');

    await expect(cashier.mutation(api.bookings.stayAddOns.archiveStayAddOn, { stayAddOnId: ownerId })).rejects.toThrow();
    await expect(otherBranchManager.mutation(api.bookings.stayAddOns.archiveStayAddOn, { stayAddOnId: ownerId })).rejects.toThrow();
    await expect(cashier.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: ownerId })).rejects.toThrow();
  });

  it('creates, updates, archives without deleting, restores, and records history for every change', async () => {
    const { t, owner, validInput } = await setup();

    const id = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      vatProfile: 'exempt',
      chargeUnit: 'per_guest_per_morning',
    });

    const created = await t.run((ctx) => ctx.db.get(id));
    expect(created).toMatchObject({
      name: 'Celebration set',
      price: 250_000,
      currency: 'THB',
      chargeUnit: 'per_guest_per_morning',
      vatProfile: 'exempt',
      noticeHours: 48,
      maxScope: 'per_stay',
      maxPerStay: 1,
      propertyScope: 'all',
      propertyIds: [],
      requiresConfirmation: true,
      questionPreferences: { menu: 'required' },
      status: 'active',
      revision: 1,
    });

    now += 1000;
    await owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
      stayAddOnId: id,
      vatProfile: 'standard',
      noticeHours: 24,
      requiresConfirmation: false,
      questionPreferences: { menu: 'off', diners: 'optional', setting: 'required' },
    });

    const updated = await t.run((ctx) => ctx.db.get(id));
    expect(updated).toMatchObject({
      vatProfile: 'standard',
      noticeHours: 24,
      requiresConfirmation: false,
      questionPreferences: { diners: 'optional', setting: 'required' },
      revision: 2,
    });

    now += 1000;
    await owner.mutation(api.bookings.stayAddOns.archiveStayAddOn, { stayAddOnId: id });
    // Archived item remains intact in DB so future sold rows keep referencing it.
    const archived = await t.run((ctx) => ctx.db.get(id));
    expect(archived).not.toBeNull();
    expect(archived?.status).toBe('archived');
    expect(archived?.archivedAt).toBe(now);

    const activeOnly = await owner.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: false });
    expect(activeOnly.items).toHaveLength(0);
    const withArchived = await owner.query(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
    expect(withArchived.items).toHaveLength(1);

    now += 1000;
    await owner.mutation(api.bookings.stayAddOns.restoreStayAddOn, { stayAddOnId: id });
    const restored = await t.run((ctx) => ctx.db.get(id));
    expect(restored?.status).toBe('active');
    expect(restored?.archivedAt).toBeUndefined();

    const history = await owner.query(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId: id });
    expect(history.map((entry) => entry.kind)).toEqual(['restored', 'archived', 'updated', 'created']);
    expect(history.every((entry) => entry.entityType === 'stayAddOn' && entry.entityId === id)).toBe(true);
  });

  it('refuses unknown custom question keys and validates all catalogue fields', async () => {
    const { owner, poolVillaId, gardenVillaId, archivedVillaId, validInput } = await setup();

    // D5: only approved stay add-on catalogue keys are accepted.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        questionPreferences: { customFreeform: 'required' },
      }),
    ).rejects.toThrow('Choose questions from the approved catalog.');

    // Blank name and invalid prices.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, name: '   ' }),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, price: -100 }),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, price: 123.45 }),
    ).rejects.toThrow();

    // Invalid notice window.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, { ...validInput, noticeHours: 10 }),
    ).rejects.toThrow();

    // Selected villas validation.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [],
      }),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [archivedVillaId],
      }),
    ).rejects.toThrow();

    // Per-stay and per-property max validation.
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        maxScope: 'per_stay',
        maxPerStay: 0,
      }),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        maxScope: 'per_property',
        maxPerStay: undefined,
        maxByPropertyId: { [poolVillaId]: 0 },
      }),
    ).rejects.toThrow();
    await expect(
      owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
        ...validInput,
        propertyScope: 'selected',
        propertyIds: [poolVillaId],
        maxScope: 'per_property',
        maxPerStay: undefined,
        maxByPropertyId: { [gardenVillaId]: 2 },
      }),
    ).rejects.toThrow();

    // Valid per-property max on selected villas succeeds.
    const extraBedId = await owner.mutation(api.bookings.stayAddOns.createStayAddOn, {
      ...validInput,
      name: 'Extra bed',
      chargeUnit: 'per_night',
      propertyScope: 'selected',
      propertyIds: [poolVillaId, gardenVillaId],
      maxScope: 'per_property',
      maxPerStay: undefined,
      maxByPropertyId: { [poolVillaId]: 1, [gardenVillaId]: 2 },
      questionPreferences: {},
    });
    expect(extraBedId).toBeTruthy();

    // Reject unknown question key on update as well.
    await expect(
      owner.mutation(api.bookings.stayAddOns.updateStayAddOn, {
        stayAddOnId: extraBedId,
        questionPreferences: { flightNumber: 'optional' },
      }),
    ).rejects.toThrow('Choose questions from the approved catalog.');
  });
});
