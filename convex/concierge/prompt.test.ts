// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import { createHarness } from '../testing/harness';
import { internal } from '../_generated/api';
import { buildPrompt } from './prompt';
it('builds the concierge prompt', async () => {
  const now = Date.UTC(2026, 10, 13, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const t = createHarness(convexTest);
    await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
    const properties = await t.run(ctx => ctx.db.query('properties').take(10));
    const settings = await t.query(internal.settings.settings.effective, {});
    const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
    for (const channel of ['web', 'line', 'facebook', 'instagram', 'whatsapp'] as const) {
      const prompt = buildPrompt({ userMessage: 'What is available?', channel, locale: 'en', siteUrl: 'https://resort.example', propertySlug: properties[0].slug }, { ...session, channel }, properties, settings, [{ role: 'user', content: 'What is available?' }], now);
      expect(prompt).toMatchSnapshot(channel);
      expect(prompt.filter(message => message.role === 'user')).toHaveLength(1);
      expect(String(prompt[0].content)).toContain('Never calculate a stay total yourself');
    }
  } finally { clock.mockRestore(); }
});

it('prints pending stay and service prices in baht with the ฿ symbol', async () => {
  const now = Date.UTC(2026, 10, 13, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const t = createHarness(convexTest);
    await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
    const properties = await t.run(ctx => ctx.db.query('properties').take(10));
    const settings = await t.query(internal.settings.settings.effective, {});
    const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
    const pendingBookingQuote = { propertySlug: properties[0].slug, checkIn: '2026-11-20', checkOut: '2026-11-23', guests: 2, guestName: 'Guest', guestPhone: '+66800000000', nights: 3, total: 2_550_000, currency: 'THB', createdAt: now };
    const service = { serviceSlug: 'thai-massage', serviceName: 'Thai massage', durationMin: 90, start: now + 86_400_000, guestName: 'Guest', guestPhone: '+66800000000', price: 145_000, currency: 'THB', createdAt: now };
    const prompt = buildPrompt({ userMessage: 'yes', channel: 'whatsapp', locale: 'en' }, { ...session, channel: 'whatsapp', pendingBookingQuote, pendingServiceQuotes: { items: [service] } }, properties, settings, [{ role: 'user', content: 'yes' }], now);
    const system = String(prompt[0].content);
    expect(system).toContain('total ฿25,500.');
    expect(system).toContain('Guest, ฿1,450.');
    expect(system).not.toMatch(/THB \d/);
  } finally { clock.mockRestore(); }
});

it('prints a range-priced service with its deposit in baht', async () => {
  const now = Date.UTC(2026, 10, 13, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const t = createHarness(convexTest);
    await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
    const properties = await t.run(ctx => ctx.db.query('properties').take(10));
    const settings = await t.query(internal.settings.settings.effective, {});
    const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
    const serviceId = (await t.run(ctx => ctx.db.query('services').take(1)))[0]._id;
    const start = now + 86_400_000;
    const conditions = 'Final price depends on the therapist';
    const rangeOffer = { version: 'v1', serviceId, serviceSlug: 'thai-massage', serviceName: 'Thai massage', durationMin: 90, start, currency: 'THB', minimum: 80_000, maximum: 140_000, deposit: 30_000, dueNow: 30_000, conditions, cancellationPolicy: 'Deposit is refundable up to 24 hours before.' };
    const service = { serviceSlug: 'thai-massage', serviceName: 'Thai massage', durationMin: 90, start, guestName: 'Guest', guestPhone: '+66800000000', price: 80_000, rangeOffer, currency: 'THB', createdAt: now };
    const prompt = buildPrompt({ userMessage: 'yes', channel: 'whatsapp', locale: 'en' }, { ...session, channel: 'whatsapp', pendingServiceQuotes: { items: [service] } }, properties, settings, [{ role: 'user', content: 'yes' }], now);
    expect(String(prompt[0].content)).toContain(`Guest, ฿800–฿1,400 (deposit ฿300; ${conditions}).`);
  } finally { clock.mockRestore(); }
});

it('asks for one reply to every line only on a coalesced burst turn', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const properties = await t.run(ctx => ctx.db.query('properties').take(10));
  const settings = await t.query(internal.settings.settings.effective, {});
  const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
  const system = (burstText?: string) => String(buildPrompt({ userMessage: 'And a pool?', channel: 'line', ...(burstText ? { burstText } : {}) },
    { ...session, channel: 'line' }, properties, settings, [{ role: 'user', content: 'And a pool?' }], Date.now())[0].content);
  const rule = 'Answer every guest message since your last reply together in one coherent reply';
  expect(system()).not.toContain(rule);
  expect(system('Is Villa A free?\nAnd a pool?')).toContain(rule);
});

it('keeps everything before THIS CONVERSATION the same for every guest of a channel', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const properties = await t.run(ctx => ctx.db.query('properties').take(10));
  const settings = await t.query(internal.settings.settings.effective, {});
  const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
  const day = Date.UTC(2026, 10, 13, 1);
  const split = (input: { propertySlug?: string; locale?: string; burstText?: string }, guest: Partial<typeof session>, now: number) =>
    String(buildPrompt({ userMessage: 'Hi', channel: 'line', ...input }, { ...session, channel: 'line', ...guest }, properties, settings, [], now)[0].content).split('\n\nTHIS CONVERSATION:\n');
  const [first, firstEnd, ...more] = split({ propertySlug: properties[0].slug, locale: 'en' }, { visitorName: 'Anna' }, day);
  const [second, secondEnd] = split({ locale: 'th', burstText: 'Hi\nAnyone?' }, { visitorName: 'Somchai', propertySlug: properties[1].slug }, day + 86_400_000);
  expect(more).toEqual([]);
  expect(second).toBe(first);
  expect(first).toContain(`${properties[0].name} (slug: ${properties[0].slug}): up to ${properties[0].maxGuests} guests`);
  expect(first).toContain(properties[0].amenities[0]);
  expect(first).toContain('Aim for about 45 words');
  expect(first).not.toMatch(/Today is|Anna/);
  expect(firstEnd).toContain('Guest name: Anna'); expect(firstEnd).toContain('Today is 2026-11-13');
  expect(secondEnd).toContain('Guest name: Somchai'); expect(secondEnd).toContain('Today is 2026-11-14');
});

it('names the booking message a guest writes back to, and only then', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const properties = await t.run(ctx => ctx.db.query('properties').take(10));
  const settings = await t.query(internal.settings.settings.effective, {});
  const session = (await t.run(ctx => ctx.db.query('conversations').take(1)))[0];
  const now = Date.UTC(2026, 10, 13, 1), line = { role: 'user' as const, content: 'Can we come earlier?' };
  const about = { message: 'arrive' as const, at: now - 60_000, subjectType: 'stay' as const, subjectId: 'private-id' };
  const system = (history: Parameters<typeof buildPrompt>[4]) => String(buildPrompt({ userMessage: 'And a pool?', channel: 'whatsapp' }, { ...session, channel: 'whatsapp' }, properties, settings, history, now)[0].content);
  const [plain, noted] = [system([line]), system([{ ...line, about }, { role: 'user', content: 'And a pool?' }])];
  expect(plain).not.toContain('booking message "');
  expect(noted).toContain('\n- We sent this guest our booking message "Arrival day" on WhatsApp in the last two days.');
  expect(noted).not.toContain('private-id');
  expect(noted).not.toContain('flight number');
  const asked = system([{ ...line, about: { ...about, message: 'trip', asked: 'flight' } }]);
  expect(asked).toContain('booking message "Before they fly" on WhatsApp in the last three days.');
  expect(asked).toMatch(/It asked for their flight number and when they land\..*\[\[NEEDS_STAFF\]\]/);
});
