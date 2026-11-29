// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const branchIds = [await owner.run(ctx => seedTestBranch(ctx))];
  const invite = async (role: 'manager' | 'cashier') => {
    const email = `${role}@example.com`;
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds });
    const client = t.withIdentity({ emailVerified: true, email, tokenIdentifier: role });
    await client.mutation(api.auth.staffAccess.claimInvite, {});
    return client;
  };
  return { t, owner, manager: await invite('manager'), cashier: await invite('cashier') };
}

/** Real staff ids, since column ids must belong to the calendar's own table. */
async function staffIds(owner: Awaited<ReturnType<typeof setup>>['owner'], count: number) {
  const base = { role: 'Therapist', color: 'teal', workingHours: [], breaks: [] };
  const ids = [];
  for (let i = 0; i < count; i++) ids.push(await owner.mutation(api.services.commands.createStaff.createStaff, { ...base, name: `Person ${i}` }));
  return ids as string[];
}

describe('calendar preferences', () => {
  it('need operations access', async () => {
    const { t, cashier } = await setup();
    await expect(t.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).rejects.toThrow();
    await expect(cashier.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).rejects.toThrow('Not authorized');
    await expect(cashier.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', colorBy: 'service' })).rejects.toThrow('Not authorized');
    await expect(cashier.mutation(api.settings.calendarPreferences.reset, { calendar: 'staff' })).rejects.toThrow('Not authorized');
  });

  it('keep each person to their own row, per calendar', async () => {
    const { owner, manager } = await setup();
    const [a, b, c] = await staffIds(owner, 3);
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toBeNull();
    await owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', view: 'week', colorBy: 'resource', columnOrder: [b, a, b] });
    await owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', density: 'compact', hiddenColumns: [c] });

    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toMatchObject({
      calendar: 'staff', view: 'week', colorBy: 'resource', density: 'compact', columnOrder: [b, a], hiddenColumns: [c],
    });
    // The manager sees and changes only their own layout; the owner's hotel layout is separate.
    expect(await manager.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toBeNull();
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'hotel' })).toBeNull();
    await manager.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', colorBy: 'service' });
    expect(await manager.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toMatchObject({ colorBy: 'service' });
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toMatchObject({ colorBy: 'resource' });
  });

  it('reset returns every field to its default and only for the caller', async () => {
    const { owner, manager } = await setup();
    const villa = await owner.mutation(api.catalog.adminProperties.create, { name: 'Lagoon Villa' });
    await owner.mutation(api.settings.calendarPreferences.update, { calendar: 'hotel', colorBy: 'resource', hiddenColumns: [villa] });
    await manager.mutation(api.settings.calendarPreferences.update, { calendar: 'hotel', density: 'spacious' });
    await owner.mutation(api.settings.calendarPreferences.reset, { calendar: 'hotel' });
    const reset = await owner.query(api.settings.calendarPreferences.get, { calendar: 'hotel' });
    expect(reset).toEqual({ calendar: 'hotel', updatedAt: expect.any(Number) });
    expect(await manager.query(api.settings.calendarPreferences.get, { calendar: 'hotel' })).toMatchObject({ density: 'spacious' });
  });

  it('refuse unbounded, malformed or wrong-table column ids and unknown values', async () => {
    const { owner } = await setup();
    const [person] = await staffIds(owner, 1);
    const villa = await owner.mutation(api.catalog.adminProperties.create, { name: 'Lagoon Villa' });
    const many = Array.from({ length: 201 }, () => person);
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', columnOrder: many })).rejects.toThrow('too many');
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', hiddenColumns: [''] })).rejects.toThrow('invalid');
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', hiddenColumns: ['not-an-id'] })).rejects.toThrow('invalid');
    // A villa id is not a staff column, and the reverse.
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', hiddenColumns: [villa] })).rejects.toThrow('invalid');
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'hotel', columnOrder: [person] })).rejects.toThrow('invalid');
    await expect(owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', colorBy: 'rainbow' as never })).rejects.toThrow();
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toBeNull();
  });

  it('apply a migration seed only when the write creates the row, dropping bad seed ids', async () => {
    const { owner } = await setup();
    const [kept] = await staffIds(owner, 1);
    await owner.mutation(api.settings.calendarPreferences.update, {
      calendar: 'staff', view: 'week', seed: { view: 'resource', density: 'spacious', hiddenColumns: [kept, 'stale-device-id'] },
    });
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toMatchObject({ view: 'week', density: 'spacious', hiddenColumns: [kept] });
    // Later writes never bring a seed value back.
    await owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', density: 'compact', seed: { view: 'resource', density: 'spacious' } });
    expect(await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' })).toMatchObject({ view: 'week', density: 'compact' });
    // After a reset the row exists (empty), so a seed is ignored too.
    await owner.mutation(api.settings.calendarPreferences.reset, { calendar: 'staff' });
    await owner.mutation(api.settings.calendarPreferences.update, { calendar: 'staff', colorBy: 'service', seed: { view: 'resource' } });
    const after = await owner.query(api.settings.calendarPreferences.get, { calendar: 'staff' });
    expect(after).toMatchObject({ colorBy: 'service' });
    expect(after?.view).toBeUndefined();
  });
});

describe('business calendar colours', () => {
  it('let only operations admins set a villa colour, from the presets', async () => {
    const { owner, manager, cashier } = await setup();
    const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: 'Lagoon Villa' });
    await expect(cashier.mutation(api.catalog.adminProperties.setCalendarColor, { propertyId, color: 'teal' })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.catalog.adminProperties.setCalendarColor, { propertyId, color: '#ff0000' })).rejects.toThrow('calendar colours');

    await manager.mutation(api.catalog.adminProperties.setCalendarColor, { propertyId, color: 'teal' });
    const villas = await owner.query(api.bookings.admin.listCalendarProperties, {});
    expect(villas.find(villa => villa._id === propertyId)).toMatchObject({ calendarColor: 'teal' });

    // The change shows in villa history.
    const history = await owner.run(ctx => ctx.db.query('recordChanges').order('desc').take(20));
    expect(history.some(entry => entry.entityId === propertyId && (entry.after as { calendarColor?: string } | undefined)?.calendarColor === 'teal')).toBe(true);

    await owner.mutation(api.catalog.adminProperties.setCalendarColor, { propertyId, color: null });
    const cleared = await owner.query(api.bookings.admin.listCalendarProperties, {});
    expect(cleared.find(villa => villa._id === propertyId)).not.toHaveProperty('calendarColor');
  });

  it('accept preset or legacy hex staff colours and refuse anything else', async () => {
    const { owner, cashier } = await setup();
    const base = { role: 'Therapist', workingHours: [], breaks: [] };
    const preset = await owner.mutation(api.services.commands.createStaff.createStaff, { ...base, name: 'Nok', color: 'violet' });
    await owner.mutation(api.services.commands.createStaff.createStaff, { ...base, name: 'Mali', color: '#C69BC6' });
    await expect(owner.mutation(api.services.commands.createStaff.createStaff, { ...base, name: 'Arun', color: 'purple-ish' })).rejects.toThrow('calendar colours');

    await expect(cashier.mutation(api.services.commands.updateStaff.updateStaff, { staffId: preset, color: 'amber' })).rejects.toThrow('Not authorized');
    await owner.mutation(api.services.commands.updateStaff.updateStaff, { staffId: preset, color: 'amber' });
    expect((await owner.run(ctx => ctx.db.get(preset)))?.color).toBe('amber');
  });
});
