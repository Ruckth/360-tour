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

it('exposes the document readers each active villa asks for while keeping manual entry', async () => {
  const { t, owner, target, second } = await setup();
  try {
    for (const [{ propertyId }, documents] of [[target, ['thaiId', 'passport']], [second, []]] as const) {
      const profile = await owner.query(profiles.getPropertyProfile, { propertyId });
      if (!profile) throw new Error('Missing test villa registration profile.');
      await owner.mutation(profiles.publishPropertyProfile, {
        expectedRevision: profile.revision, preferences: {}, propertyId,
        policy: { ...policy, scanner: { enabled: documents.length > 0, documents: [...documents] } },
      });
    }
    const guest = { ...target, occupantId: await owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() }) };
    const pending = await owner.mutation(register.openForEdit, guest);
    expect(pending.scannerDocuments).toEqual(['passport', 'thaiId']);
    await expect(owner.query(register.roster, target)).resolves.toMatchObject({ canEdit: true, scannerDocuments: ['passport', 'thaiId'] });
    await expect(owner.query(register.roster, second)).resolves.toMatchObject({ canEdit: true, scannerDocuments: [] });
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

/** A stay in the pool villa with two registered guests, one started and one removed, and what moves it to the garden villa. */
async function stayWithGuests() {
  const s = await setup();
  const profileRevision = await s.enableVilla();
  const add = () => s.owner.mutation(register.addGuest, { ...s.target, requestId: crypto.randomUUID() });
  const ids = [await add(), await add(), await add(), await add()];
  for (const [index, occupantId] of ids.slice(0, 2).entries()) await s.owner.mutation(register.confirmRegistration, {
    ...s.target, occupantId, expectedRevision: 0, profileRevision, requestId: crypto.randomUUID(),
    answers: { legalName: `Sample ${index + 1}`, documentType: 'passport', documentNumber: `SAMPLE000${index + 1}` },
  });
  await s.owner.mutation(register.removeGuest, { ...s.target, occupantId: ids[3], expectedRevision: 0, requestId: crypto.randomUUID(), reason: 'duplicate' });
  const stay = async () => (await s.t.run(ctx => ctx.db.get(s.target.bookingId)))!;
  await s.t.run(ctx => ctx.db.patch(s.second.bookingId, { checkIn: isoInDays(20), checkOut: isoInDays(21) }));
  await s.t.run(async ctx => { for (const row of await ctx.db.query('availability').collect()) if (row.propertyId === s.second.propertyId) await ctx.db.delete(row._id); });
  const move = async (propertyId: typeof s.target.propertyId, fields: { moveGuests?: boolean; checkOut?: string; undoKey?: string } = {}, who: Pick<typeof s.owner, 'mutation'> = s.owner) => {
    const { guestName, guestPhone, guests, checkIn, checkOut, revision } = await stay();
    return await who.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: s.target.bookingId, guestName, guestPhone, guests, checkIn, checkOut, expectedRevision: revision, propertyId, ...fields });
  };
  const records = () => s.t.run(ctx => ctx.db.query('occupantRegistrations').collect());
  const events = async () => (await s.t.run(ctx => ctx.db.query('occupantRegistrationEvents').collect()));
  const rosterAt = (propertyId: typeof s.target.propertyId) => s.owner.query(register.roster, { bookingId: s.target.bookingId, propertyId });
  return { ...s, ids, stay, move, records, events, rosterAt, profileRevision };
}

it('moves the registered guests with the stay in the same save, their records untouched and unread', async () => {
  const s = await stayWithGuests();
  await s.enableVilla(s.second.propertyId);
  const before = await s.records();
  const quote = await s.owner.query(api.bookings.admin.quoteBookingEdit, { bookingId: s.target.bookingId, propertySlug: 'garden-villa', checkIn: isoInDays(1), checkOut: isoInDays(2), guests: 2 });
  expect(quote.movingGuests).toEqual({ count: 3, registered: 2, allowed: true, registerThere: true });
  expect(JSON.stringify(quote)).not.toMatch(/Sample|SAMPLE/);

  // Without a yes it is refused as before, and nothing moved.
  await expect(s.move(s.second.propertyId)).rejects.toThrow('Remove the staying guests before moving');
  await expect(s.move(s.second.propertyId, { moveGuests: false })).rejects.toThrow('Remove the staying guests before moving');
  expect((await s.stay()).propertyId).toBe(s.target.propertyId);

  await s.move(s.second.propertyId, { moveGuests: true });
  expect((await s.stay()).propertyId).toBe(s.second.propertyId);
  expect(await s.records()).toEqual(before);
  expect((await s.rosterAt(s.second.propertyId))?.guests).toMatchObject([
    { id: s.ids[0], number: 1, status: 'registered', maskedDocument: '••••' }, { id: s.ids[1], number: 2, status: 'registered', maskedDocument: '••••' }, { id: s.ids[2], number: 3, status: 'pending', maskedDocument: null },
  ]);
  await expect(s.rosterAt(s.target.propertyId)).resolves.toBeNull();

  // The history of each guest: who moved them, from where to where. Nobody opened or revealed anything.
  const events = await s.events();
  expect(events.filter(event => event.kind === 'moved')).toMatchObject(s.ids.slice(0, 3).map(occupantId => ({ occupantId, fromPropertyId: s.target.propertyId, propertyId: s.second.propertyId, actor: 'owner@example.com' })));
  expect(events.filter(event => event.kind === 'opened_for_edit' || event.kind === 'revealed_document_number')).toEqual([]);
  // The guest who was removed stays where that happened.
  expect(await s.t.run(ctx => ctx.db.get(s.ids[3]))).toMatchObject({ propertyId: s.target.propertyId, status: 'removed' });
  // The saved number can still be shown in the new villa, by who may, with a reason.
  await expect(s.owner.mutation(register.revealDocumentNumber, { ...s.target, propertyId: s.second.propertyId, occupantId: s.ids[0], expectedRevision: 2, purpose: 'verify_original' })).resolves.toBe('SAMPLE0001');
});

it('brings the registered guests back with Undo of the move, or refuses once their register changed there', async () => {
  const s = await stayWithGuests(), undo = (key: string) => s.owner.mutation(api.bookings.commands.undoStay.undoStay, { key });
  await s.enableVilla(s.second.propertyId);
  const before = await s.records(), home = (await s.rosterAt(s.target.propertyId))?.guests;
  await s.move(s.second.propertyId, { moveGuests: true, undoKey: 'move-press-1' });
  expect((await s.rosterAt(s.second.propertyId))?.guests).toHaveLength(3);
  await undo('move-press-1');
  expect((await s.stay()).propertyId).toBe(s.target.propertyId);
  expect((await s.rosterAt(s.target.propertyId))?.guests).toMatchObject(home!.map(({ id, number, status }) => ({ id, number, status })));
  await expect(s.rosterAt(s.second.propertyId)).resolves.toBeNull();
  expect(await s.records()).toEqual(before);

  await s.move(s.second.propertyId, { moveGuests: true, undoKey: 'move-press-2' });
  await s.owner.mutation(register.addGuest, { bookingId: s.target.bookingId, propertyId: s.second.propertyId, requestId: crypto.randomUUID() });
  await expect(undo('move-press-2')).rejects.toThrow('the guest register of this stay was changed since');
  expect((await s.stay()).propertyId).toBe(s.second.propertyId);
  expect((await s.rosterAt(s.second.propertyId))?.guests).toHaveLength(4);
});

it('keeps guests and villa together: a refused move moves nobody, and a move back brings everyone', async () => {
  const s = await stayWithGuests();
  await s.enableVilla(s.second.propertyId);
  // The other villa is taken for these nights.
  await s.t.run(ctx => ctx.db.patch(s.second.bookingId, { checkIn: isoInDays(1), checkOut: isoInDays(2) }));
  await expect(s.move(s.second.propertyId, { moveGuests: true })).rejects.toThrow();
  expect((await s.rosterAt(s.target.propertyId))?.guests).toHaveLength(3);
  expect((await s.events()).filter(event => event.kind === 'moved')).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(s.second.bookingId, { checkIn: isoInDays(20), checkOut: isoInDays(21) }));

  await s.move(s.second.propertyId, { moveGuests: true });
  const there = { bookingId: s.target.bookingId, propertyId: s.second.propertyId };
  const fourth = await s.owner.mutation(register.addGuest, { ...there, requestId: crypto.randomUUID() });
  await s.move(s.target.propertyId, { moveGuests: true });
  const back = (await s.rosterAt(s.target.propertyId))!.guests;
  expect(back.map(guest => guest.id).sort()).toEqual([...s.ids.slice(0, 3), fourth].sort());
  // Every guest on the register has a number of their own.
  expect(back.map(guest => guest.number).sort()).toEqual([1, 2, 3, 4]);
  // Other changes of the stay leave the register alone.
  await s.move(s.target.propertyId, { checkOut: isoInDays(3), moveGuests: true });
  expect((await s.events()).filter(event => event.kind === 'moved')).toHaveLength(7);
});

it('takes nobody into a register somebody may open out of one they may not', async () => {
  const s = await stayWithGuests(), garden = s.second.propertyId, pool = s.target.propertyId;
  await s.enableVilla(garden);
  const third = await s.t.run(async ctx => {
    const { _id, _creationTime, ...villa } = (await ctx.db.get(garden))!; void _id; void _creationTime;
    return await ctx.db.insert('properties', { ...villa, name: 'Hill Villa', slug: 'hill-villa' });
  });
  const grant = async (villas: (typeof pool)[] | null) => {
    const before = await s.t.run(async ctx => (await ctx.db.query('staffGrants').collect()).find(row => row.email === 'desk@example.com'));
    if (before) await s.t.run(ctx => ctx.db.patch(before._id, { registrationPropertyIds: villas ?? undefined }));
    else await s.grantDesk();
  };
  const quoted = async (propertySlug: string) => (await s.desk.query(api.bookings.admin.quoteBookingEdit, { bookingId: s.target.bookingId, propertySlug, checkIn: isoInDays(1), checkOut: isoInDays(2), guests: 2 })).movingGuests;
  const REFUSED = 'on the guest register of a villa you can’t open';
  await grant(null);

  // This manager has the register of the garden villa only.
  await grant([garden]);
  expect(await quoted('garden-villa')).toEqual({ count: 3, registered: 2, allowed: false, registerThere: true });
  await expect(s.move(garden, { moveGuests: true }, s.desk)).rejects.toThrow(REFUSED);
  expect((await s.stay()).propertyId).toBe(pool);
  expect((await s.events()).filter(event => event.kind === 'moved')).toEqual([]);

  // Between two villas that are both closed to them they may move it, and still read nothing; from there the garden stays shut.
  expect(await quoted('hill-villa')).toMatchObject({ allowed: true });
  await s.move(third, { moveGuests: true }, s.desk);
  await expect(s.desk.mutation(register.openForEdit, { bookingId: s.target.bookingId, propertyId: third, occupantId: s.ids[0] })).rejects.toThrow('unavailable');
  await expect(s.move(garden, { moveGuests: true }, s.desk)).rejects.toThrow(REFUSED);

  // With both registers, or with neither, the villa changes as for the owner.
  await grant([garden, third]);
  await s.move(garden, { moveGuests: true }, s.desk);
  await grant(null);
  await s.move(pool, { moveGuests: true }, s.desk);
  expect((await s.rosterAt(pool))?.guests).toHaveLength(3);
  // A villa they may open can always be left.
  await grant([pool]);
  expect(await quoted('garden-villa')).toMatchObject({ allowed: true });

  // Without registered guests there is nothing to keep shut.
  await grant([garden]);
  await s.t.run(async ctx => { for (const id of s.ids) await ctx.db.patch(id, { status: 'removed' }); });
  expect(await quoted('garden-villa')).toBeNull();
  await s.move(garden, {}, s.desk);
  expect((await s.stay()).propertyId).toBe(garden);
}, 15_000);

it('moves guests to a villa without a register too: they stay listed, and are deleted on their own day', async () => {
  const s = await stayWithGuests();
  const [{ purgeAt }] = await s.records();
  const quote = await s.owner.query(api.bookings.admin.quoteBookingEdit, { bookingId: s.target.bookingId, propertySlug: 'garden-villa', checkIn: isoInDays(1), checkOut: isoInDays(2), guests: 2 });
  expect(quote.movingGuests).toEqual({ count: 3, registered: 2, allowed: true, registerThere: false });
  await s.move(s.second.propertyId, { moveGuests: true });
  expect(await s.rosterAt(s.second.propertyId)).toMatchObject({ canAdd: false, canEdit: false, guests: [{ number: 1 }, { number: 2 }, { number: 3 }] });
  vi.useFakeTimers();
  try {
    vi.setSystemTime(purgeAt + day);
    await s.t.mutation(internal.bookings.occupantRegistration.purgeExpired, {});
    expect(await s.records()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('says how many guests the booking is for, and gives a new guest the number of the row that was empty', async () => {
  const { owner, target, enableVilla } = await setup();
  await enableVilla();
  const add = () => owner.mutation(register.addGuest, { ...target, requestId: crypto.randomUUID() });
  await expect(owner.query(register.roster, target)).resolves.toMatchObject({ expected: 2, guests: [] });
  const [, second] = [await add(), await add()];
  await owner.mutation(register.removeGuest, { ...target, occupantId: second, expectedRevision: 0, requestId: crypto.randomUUID(), reason: 'duplicate' });
  await add();
  expect((await owner.query(register.roster, target))?.guests.map(guest => guest.number)).toEqual([1, 2]);
  // Two desks tap the same empty row: the second one is told, and no guest too many is made.
  const row = (number: number) => owner.mutation(register.addGuest, { ...target, number, requestId: crypto.randomUUID() });
  await expect(row(2)).rejects.toThrow('Guest 2 was just added at another desk.');
  await row(4);
  for (const wrong of [0, -1, 1.5, 201]) await expect(row(wrong)).rejects.toThrow('Invalid registration request');
  expect((await owner.query(register.roster, target))?.guests.map(guest => guest.number)).toEqual([1, 2, 4]);
});
