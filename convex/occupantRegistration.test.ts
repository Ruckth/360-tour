// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const register = api.bookings.occupantRegistration;
const profiles = api.settings.intakeProfiles;
const day = 86_400_000;
const isoInDays = (days: number) => new Date(Date.now() + days * day).toISOString().slice(0, 10);
const policy = { enabled: true, notice: 'Used for the villa guest register.', retentionDays: 30, scanner: { enabled: false, documents: [] } };

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true });
  const email = 'desk@example.com';
  const desk = t.withIdentity({ email, emailVerified: true, tokenIdentifier: 'issuer|desk' });
  const { propertyId, secondPropertyId, branchId } = await t.run(async ctx => {
    const villa = {
      tagline: '', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
      bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [],
      directDiscountPercent: 0, status: 'active' as const,
    };
    return {
      propertyId: await ctx.db.insert('properties', { ...villa, name: 'Pool Villa', slug: 'pool-villa' }),
      secondPropertyId: await ctx.db.insert('properties', { ...villa, name: 'Garden Villa', slug: 'garden-villa' }),
      branchId: await seedTestBranch(ctx),
    };
  });
  const create = (slug: 'pool-villa' | 'garden-villa') => owner.mutation(api.bookings.commands.createBooking.createBooking, {
    propertySlug: slug, guestName: 'Stay coordinator', guestPhone: '+66 81 111 2222',
    checkIn: isoInDays(1), checkOut: isoInDays(2), guests: 2, confirmed: true,
  });
  const target = { bookingId: await create('pool-villa'), propertyId };
  const second = { bookingId: await create('garden-villa'), propertyId: secondPropertyId };
  async function enableVilla(villaId = propertyId) {
    const profile = await owner.query(profiles.getPropertyProfile, { propertyId: villaId });
    if (!profile) throw new Error("Missing test villa registration profile.");
    return owner.mutation(profiles.publishPropertyProfile, { expectedRevision: profile.revision, preferences: {}, propertyId: villaId, policy });
  }
  async function grantDesk() {
    const grantId = await owner.mutation(api.auth.staffAccess.setGrant, {
      email, role: 'manager', branchIds: [branchId], registrationPropertyIds: [propertyId], expectedGrant: null,
    });
    await desk.mutation(api.auth.staffAccess.claimInvite, {});
    return grantId;
  }
  return { t, desk, owner, target, second, enableVilla, grantDesk };
}

it('registers two occupants independently with replay and revision checks, preserving the stay and booker', async () => {
  const { t, owner, target, enableVilla } = await setup();
  const before = await t.run(ctx => ctx.db.get(target.bookingId));
  await expect(owner.query(register.roster, target)).resolves.toBeNull();
  const profileRevision = await enableVilla();
  await expect(owner.query(register.roster, target)).resolves.toMatchObject({ guests: [] });
  const addFirst = { ...target, requestId: crypto.randomUUID() };
  const first = await owner.mutation(register.addGuest, addFirst);
  await expect(owner.mutation(register.addGuest, addFirst)).resolves.toBe(first);
  const second = await owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() });
  expect(first).not.toBe(second);
  const args = {
    ...target, occupantId: first, expectedRevision: 0, profileRevision, requestId: crypto.randomUUID(),
    answers: { legalName: 'First occupant', documentType: 'passport', documentNumber: 'SAMPLE8473' },
  };
  await expect(owner.mutation(register.confirmRegistration, {
    ...args, answers: { ...args.answers, dateOfBirth: '1990-01-01' },
  })).rejects.toThrow('Check the required registration fields');
  await expect(owner.mutation(register.confirmRegistration, args)).resolves.toBe(1);
  await expect(owner.mutation(register.confirmRegistration, args)).resolves.toBe(1);
  await expect(owner.mutation(register.confirmRegistration, { ...args, requestId: crypto.randomUUID() })).rejects.toThrow('changed at another desk');
  const roster = await owner.query(register.roster, target);
  expect(roster).toMatchObject({ guests: [
    { id: first, status: 'registered', maskedDocument: '••••' },
    { id: second, status: 'pending', maskedDocument: null },
  ] });
  expect(JSON.stringify(roster)).not.toMatch(/First occupant|SAMPLE8473/);
  const review = await owner.mutation(register.openForEdit, { ...target, occupantId: first });
  expect(review).toMatchObject({ hasSavedDocumentNumber: true, answers: {
    legalName: args.answers.legalName, documentType: args.answers.documentType,
  } });
  expect(JSON.stringify(review)).not.toContain('SAMPLE8473');
  await owner.mutation(register.confirmRegistration, {
    ...args, occupantId: second, requestId: crypto.randomUUID(),
    answers: { legalName: 'Second occupant', documentType: 'thaiId', documentNumber: '1111111111111' },
  });
  const events = await t.run(ctx => ctx.db.query('occupantRegistrationEvents').collect());
  expect(events.filter(event => event.kind === 'confirmed')).toHaveLength(2);
  expect(events.filter(event => event.kind === 'opened_for_edit')).toHaveLength(1);
  expect(JSON.stringify(events)).not.toMatch(/First occupant|SAMPLE8473/);
  expect(await t.run(ctx => ctx.db.get(target.bookingId))).toEqual(before);
  const adminView = await owner.query(api.bookings.admin.getForAdmin, { bookingId: target.bookingId });
  expect(adminView?.guestName).toBe('Stay coordinator');
  expect(JSON.stringify(adminView)).not.toMatch(/First occupant|SAMPLE8473/);
  if (!before?.accessToken) throw new Error('Missing test booking link token.');
  const guestView = await t.query(api.bookings.bookings.getById, { id: target.bookingId, accessToken: before.accessToken });
  expect(guestView?.propertyName).toBe('Pool Villa');
  expect(JSON.stringify(guestView)).not.toMatch(/First occupant|SAMPLE8473/);
}, 15_000);

it('requires a villa grant and checks booking-to-occupant association for every private edit', async () => {
  const { t, desk, owner, target, second, enableVilla, grantDesk } = await setup();
  await enableVilla();
  await enableVilla(second.propertyId);
  await grantDesk();
  const first = await desk.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() });
  const other = await owner.mutation(register.addGuest, { ...second, requestId: crypto.randomUUID() });
  await expect(desk.query(register.roster, second)).resolves.toBeNull();
  await expect(desk.mutation(register.openForEdit, { ...second, occupantId: other })).rejects.toThrow('unavailable');
  await expect(desk.mutation(register.openForEdit, { ...target, occupantId: other })).rejects.toThrow('unavailable');
  await expect(desk.mutation(register.openForEdit, { ...second, propertyId: target.propertyId, occupantId: first })).rejects.toThrow('unavailable');
  await expect(t.query(register.roster, target)).rejects.toThrow('Not authenticated');
  const person = (await owner.query(api.auth.staffAccess.listPeople, {})).find(row => row.email === 'desk@example.com');
  expect(person?.registrationPropertyIds).toEqual([target.propertyId]);
  if (!person?.staffGrant) throw new Error('Missing test desk grant.');
  await owner.mutation(api.auth.staffAccess.setGrant, {
    email: person.email, role: 'manager', branchIds: person.branchIds, registrationPropertyIds: [],
    expectedGrant: { id: person.staffGrant.id, revision: person.staffGrant.revision },
  });
  await expect(desk.query(register.roster, target)).resolves.toBeNull();
  await expect(desk.mutation(register.openForEdit, { ...target, occupantId: first })).rejects.toThrow('unavailable');
  await expect(desk.mutation(register.revealDocumentNumber, {
    ...target, occupantId: first, expectedRevision: 0, purpose: 'verify_original',
  })).rejects.toThrow('unavailable');
});

it('withdraws a guest through an audited correction and deletes the restricted record at the original deadline', async () => {
  const { t, owner, target, enableVilla } = await setup();
  const profileRevision = await enableVilla();
  const occupantId = await owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() });
  const answers = { legalName: 'Synthetic occupant', documentType: 'passport', documentNumber: 'P12345' };
  await owner.mutation(register.confirmRegistration, {
    ...target, occupantId, profileRevision, expectedRevision: 0, requestId: crypto.randomUUID(), answers,
  });
  const correction = { ...target, occupantId, expectedRevision: 1, requestId: crypto.randomUUID(), reason: 'headcount_changed' as const };
  await owner.mutation(register.removeGuest, correction);
  await owner.mutation(register.removeGuest, correction);
  await expect(owner.query(register.roster, target)).resolves.toMatchObject({ guests: [] });
  await expect(owner.mutation(register.openForEdit, { ...target, occupantId })).rejects.toThrow('cannot be edited');
  const readRecords = () => t.run(ctx => ctx.db.query('occupantRegistrations').collect());
  const [stored] = await readRecords();
  expect(stored.answers).toEqual(answers);
  expect(stored.purgeAt).toBeGreaterThan(Date.now());
  await expect(t.mutation(internal.bookings.occupantRegistration.purgeExpired, {})).resolves.toBe(0);
  await t.run(ctx => ctx.db.patch(stored._id, { purgeAt: Date.now() - 1 }));
  await expect(t.mutation(internal.bookings.occupantRegistration.purgeExpired, {})).resolves.toBe(1);
  expect(await readRecords()).toEqual([]);
  const events = await t.run(ctx => ctx.db.query('occupantRegistrationEvents').collect());
  expect(events.filter(event => event.kind === 'removed')).toMatchObject([{ reason: 'headcount_changed' }]);
  expect(events.filter(event => event.kind === 'purged')).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain('P12345');
});

it('exposes only qualified document readers for the configured villa while keeping manual entry', async () => {
  const { t, owner, target, second } = await setup();
  try {
    vi.stubEnv('GUEST_OCR_PILOT_PROPERTY_ID', '');
    vi.stubEnv('GUEST_OCR_QUALIFIED_DOCUMENTS', '');
    for (const { propertyId } of [target, second]) {
      const profile = await owner.query(profiles.getPropertyProfile, { propertyId });
      if (!profile) throw new Error('Missing test villa registration profile.');
      await owner.mutation(profiles.publishPropertyProfile, {
        expectedRevision: profile.revision, preferences: {}, propertyId,
        policy: { ...policy, scanner: { enabled: true, documents: ['thaiId', 'passport'] } },
      });
    }
    const guest = { ...target, occupantId: await owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() }) };
    const pending = await owner.mutation(register.openForEdit, guest);
    expect(pending.scannerDocuments).toEqual([]);
    await expect(owner.query(register.roster, target)).resolves.toMatchObject({ canEdit: true, scannerDocuments: [] });
    vi.stubEnv('GUEST_OCR_PILOT_PROPERTY_ID', target.propertyId);
    vi.stubEnv('GUEST_OCR_QUALIFIED_DOCUMENTS', 'passport,unsupported');
    await expect(owner.query(register.roster, target)).resolves.toMatchObject({ canEdit: true, scannerDocuments: ['passport'] });
    await expect(owner.mutation(register.openForEdit, guest)).resolves.toMatchObject({ scannerDocuments: ['passport'] });
    await expect(owner.query(register.roster, second)).resolves.toMatchObject({ canEdit: true, scannerDocuments: [] });
    await expect(owner.query(profiles.getPropertyProfile, { propertyId: target.propertyId })).resolves.toMatchObject({
      policy: { scanner: { enabled: true, documents: ['passport', 'thaiId'] } }, qualifiedScannerDocuments: ['passport'],
    });
    await expect(owner.mutation(register.confirmRegistration, {
      ...guest, expectedRevision: 0, profileRevision: pending.profileRevision, requestId: crypto.randomUUID(),
      answers: { legalName: 'Manually entered guest', documentType: 'thaiId', documentNumber: 'SYNTHETIC' },
    })).resolves.toBe(1);
    await t.run(ctx => ctx.db.patch(target.propertyId, { status: 'archived' }));
    await expect(owner.query(register.roster, target)).resolves.toMatchObject({ scannerDocuments: [] });
  } finally {
    vi.unstubAllEnvs();
  }
}, 15_000);

it('masks saved numbers, preserves the number on other edits, and audits each explicit reveal', async () => {
  const { t, owner, desk, target, enableVilla, grantDesk } = await setup();
  const profileRevision = await enableVilla();
  const grantId = await grantDesk();
  if (!grantId) throw new Error('Missing test registration grant.');
  const occupantId = await owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() });
  const scope = { ...target, occupantId };
  const answers = { legalName: 'First name', documentType: 'passport', documentNumber: 'SYNTHETIC844923' };
  await owner.mutation(register.confirmRegistration, {
    ...scope, profileRevision, expectedRevision: 0, requestId: crypto.randomUUID(), answers,
  });
  const edit = await desk.mutation(register.openForEdit, scope);
  expect(edit.hasSavedDocumentNumber).toBe(true);
  expect(edit.answers.documentNumber).toBeUndefined();
  await expect(desk.mutation(register.confirmRegistration, {
    ...scope, profileRevision, expectedRevision: 1, requestId: crypto.randomUUID(),
    answers: { ...edit.answers, documentType: 'thaiId' },
  })).rejects.toThrow('Check the required registration fields');
  await expect(desk.mutation(register.confirmRegistration, {
    ...scope, profileRevision, expectedRevision: 1, requestId: crypto.randomUUID(),
    answers: { ...edit.answers, legalName: 'Corrected spelling' },
  })).resolves.toBe(2);
  const reveal = { ...scope, expectedRevision: 2, purpose: 'verify_original' as const };
  await expect(desk.mutation(register.revealDocumentNumber, { ...reveal, expectedRevision: 1 }))
    .rejects.toThrow('changed at another desk');
  await expect(desk.mutation(register.revealDocumentNumber, reveal)).resolves.toBe(answers.documentNumber);
  const events = await t.run(ctx => ctx.db.query('occupantRegistrationEvents').collect());
  expect(events.filter(event => event.kind === 'revealed_document_number')).toMatchObject([
    { occupantId, purpose: 'verify_original', actor: 'desk@example.com', revision: 2 },
  ]);
  expect(JSON.stringify(events)).not.toContain(answers.documentNumber);
  await t.run(ctx => ctx.db.patch(grantId, { registrationPropertyIds: [] }));
  await expect(desk.mutation(register.revealDocumentNumber, reveal)).rejects.toThrow('unavailable');
  await t.run(async ctx => {
    const row = await ctx.db.query('occupantRegistrations').withIndex('by_occupantId', q => q.eq('occupantId', occupantId)).unique();
    if (!row) throw new Error('Missing test registration.');
    await ctx.db.patch(row._id, { purgeAt: Date.now() - 1 });
  });
  await expect(owner.mutation(register.revealDocumentNumber, reveal)).rejects.toThrow('expired');
  await expect(t.mutation(internal.bookings.occupantRegistration.purgeExpired, {})).resolves.toBe(1);
  await expect(owner.mutation(register.revealDocumentNumber, reveal)).rejects.toThrow('unavailable');
}, 15_000);
