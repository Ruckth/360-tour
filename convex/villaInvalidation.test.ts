// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
const secret = 'isolated-test-villa-cache-signing-secret';
const origin = 'https://fixture-start.vercel.app';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setup() {
  vi.useFakeTimers();
  vi.stubEnv('START_VILLA_INVALIDATION_ORIGIN', '');
  vi.stubEnv('START_VILLA_INVALIDATION_SECRET', '');
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { email: 'villa-cache-admin@example.com', emailVerified: true });
  const propertyId = await admin.mutation(api.catalog.adminProperties.create, { name: 'Old Villa' });
  await admin.mutation(api.catalog.properties.update, { propertyId, pricePerNight: 15_000, images: ['/villa.webp'], status: 'active' });
  return { t, admin, propertyId };
}

it('delivers both slugs for committed renames and retries temporary delivery failures', async () => {
  const { t, admin, propertyId } = await setup();
  vi.stubEnv('START_VILLA_INVALIDATION_ORIGIN', origin);
  vi.stubEnv('START_VILLA_INVALIDATION_SECRET', secret);
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);
  await admin.mutation(api.catalog.adminProperties.setSlug, { propertyId, slug: 'new-villa' });
  await expect(t.query(api.catalog.publicProperties.getBySlug, { slug: 'old-villa' })).resolves.toBeNull();
  await expect(t.query(api.catalog.publicProperties.getBySlug, { slug: 'new-villa' }))
    .resolves.toMatchObject({ villa: { slug: 'new-villa' } });

  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const [target, options] of fetcher.mock.calls) {
    expect(target).toBe(origin + '/api/internal/villa-cache');
    expect(options).toMatchObject({
      method: 'POST', redirect: 'error', body: '{"slugs":["old-villa","new-villa"]}',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    });
  }
});

const therapist = (admin: Awaited<ReturnType<typeof setup>>['admin']) =>
  admin.mutation(api.services.commands.createStaff.createStaff, {
    name: 'Mali', role: 'Therapist', color: '#abc', breaks: [], workingHours: [{ weekday: 1, start: '09:00', end: '18:00' }],
  });

it('clears the service pages only after an edit guests can see', async () => {
  const { t, admin } = await setup();
  vi.stubEnv('START_VILLA_INVALIDATION_ORIGIN', origin);
  vi.stubEnv('START_VILLA_INVALIDATION_SECRET', secret);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);
  const calls = async () => {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return fetcher.mock.calls.splice(0).map(([, options]) => options?.body);
  };
  const services = api.services.commands;
  const staffId = await therapist(admin);
  const serviceId = await admin.mutation(services.createService.createService, {
    slug: 'thai', name: 'Thai massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 80_000, currency: 'THB', staffIds: [staffId],
  });
  expect(await calls()).toEqual(['{"services":true}']);
  await admin.mutation(services.updateService.updateService, { serviceId, price: 90_000 });
  expect(await calls()).toEqual(['{"services":true}']);
  // Turnaround time is for the desk; the public page never shows it.
  await admin.mutation(services.updateService.updateService, { serviceId, bufferMin: 20 });
  expect(await calls()).toEqual([]);
  await admin.mutation(services.archiveService.archiveService, { serviceId });
  expect(await calls()).toEqual(['{"services":true}']);
  // Archived: nothing public left to change.
  await admin.mutation(services.updateService.updateService, { serviceId, price: 95_000 }).catch(() => undefined);
  expect(await calls()).toEqual([]);
});

it('retries a service clearing call as itself', async () => {
  const { t, admin } = await setup();
  vi.stubEnv('START_VILLA_INVALIDATION_ORIGIN', origin);
  vi.stubEnv('START_VILLA_INVALIDATION_SECRET', secret);
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);
  const staffId = await therapist(admin);
  await admin.mutation(api.services.commands.createService.createService, {
    slug: 'thai', name: 'Thai massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 80_000, currency: 'THB', staffIds: [staffId],
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(fetcher.mock.calls.map(([, options]) => options?.body)).toEqual(['{"services":true}', '{"services":true}']);
});

it('clears the guest pages at once and once more a minute later, only when the public contacts change', async () => {
  const { t, admin } = await setup();
  vi.stubEnv('START_VILLA_INVALIDATION_ORIGIN', origin);
  vi.stubEnv('START_VILLA_INVALIDATION_SECRET', secret);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);
  const calls = async () => {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return fetcher.mock.calls.splice(0).map(([, options]) => options?.body);
  };
  const business = { businessName: 'Resort', tagline: '', contactEmail: 'desk@resort.example', contactPhone: '000', whatsapp: '', lineId: '', lineUrl: '',
    address: '', currency: 'THB', timezone: 'Asia/Bangkok', checkInTime: '14:00', checkOutTime: '11:00', cancellationPolicy: '' };
  await admin.mutation(api.settings.settings.update, { business });
  expect(await calls()).toEqual(['{"contacts":true}', '{"contacts":true}']);
  // Nothing guests are shown in the first view changed.
  await admin.mutation(api.settings.settings.update, { business: { ...business, tagline: 'Quiet bay' } });
  await admin.mutation(api.settings.settings.update, { email: { fromName: 'Desk', ownerNotificationEmail: '', footer: '' } });
  expect(await calls()).toEqual([]);
  await admin.mutation(api.settings.settings.update, { business: { ...business, contactPhone: '111' } });
  expect(await calls()).toHaveLength(2);
});
