// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { asAdmin, createHarness } from '../testing/harness';
import { acceptTestEvent } from '../testing/turn.test-support';
import { TEMPLATE_CACHE_TTL_MS, utilityTemplates } from './templateCache';
import { FollowUpProviderError, templateUnavailable, type UtilityTemplate } from './followUpDelivery';

/** Lets one test make cache invalidation fail; every other call runs the real implementation. */
const invalidation = vi.hoisted(() => ({ fail: false }));
vi.mock('./templateCache', async importOriginal => {
  const actual = await importOriginal<typeof import('./templateCache')>();
  return {
    ...actual,
    invalidateUtilityTemplates: async (...args: Parameters<typeof actual.invalidateUtilityTemplates>) => {
      if (invalidation.fail) throw new Error('database unavailable');
      return await actual.invalidateUtilityTemplates(...args);
    },
  };
});

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T06:00:00Z')); });
afterEach(() => { invalidation.fail = false; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const env = { WHATSAPP_BUSINESS_ACCOUNT_ID: '123456' };
const businessAccountId = '123456';
const callback: UtilityTemplate = { name: 'callback', language: 'en', text: 'Your request is ready.' };
const cachedRows = (t: ReturnType<typeof createHarness>) => t.run(ctx => ctx.db.query('whatsappTemplateCache').collect());
const served = (t: ReturnType<typeof createHarness>) => t.query(internal.messaging.templateCache.read, { businessAccountId });

it('serves the stored list for 15 minutes, then refreshes it from Graph', async () => {
  const t = createHarness(convexTest);
  const fetchTemplates = vi.fn(async () => [callback]);
  const read = (fresh?: boolean) => t.action(ctx => utilityTemplates(ctx, env, { fetchTemplates, fresh }));

  expect(await read()).toEqual([callback]);
  expect(await read()).toEqual([callback]);
  expect(fetchTemplates).toHaveBeenCalledTimes(1);
  expect(await cachedRows(t)).toMatchObject([{ businessAccountId, templates: [callback], fetchedAt: Date.now() }]);

  vi.setSystemTime(Date.now() + TEMPLATE_CACHE_TTL_MS - 1);
  await read();
  expect(fetchTemplates).toHaveBeenCalledTimes(1);

  const renamed = { ...callback, text: 'Your request is now ready.' };
  fetchTemplates.mockResolvedValue([renamed]);
  vi.setSystemTime(Date.now() + 1);
  expect(await read()).toEqual([renamed]);
  expect(fetchTemplates).toHaveBeenCalledTimes(2);
  expect(await cachedRows(t)).toHaveLength(1);

  expect(await read(true)).toEqual([renamed]);
  expect(fetchTemplates).toHaveBeenCalledTimes(3);
});

it('stores nothing without a business account, and an oversized list clears the stored one', async () => {
  const t = createHarness(convexTest);
  const fetchTemplates = vi.fn(async () => [callback]);
  await t.action(ctx => utilityTemplates(ctx, {}, { fetchTemplates }));
  await t.action(ctx => utilityTemplates(ctx, {}, { fetchTemplates }));
  expect(fetchTemplates).toHaveBeenCalledTimes(2);
  expect(await cachedRows(t)).toEqual([]);

  await t.action(ctx => utilityTemplates(ctx, env, { fetchTemplates }));
  expect(await served(t)).toMatchObject({ templates: [callback] });
  vi.setSystemTime(Date.now() + 1);
  const many = Array.from({ length: 300 }, (_, i) => ({ name: `t${i}`, language: 'th', text: 'ก'.repeat(1000) }));
  expect(await t.action(ctx => utilityTemplates(ctx, env, { fresh: true, fetchTemplates: async () => many }))).toHaveLength(300);
  expect(await served(t)).toBeNull();
  vi.setSystemTime(Date.now() + 1);
  await t.action(ctx => utilityTemplates(ctx, env, { fetchTemplates }));
  expect(fetchTemplates).toHaveBeenCalledTimes(4);
});

it('never lets an older read overwrite a newer list or restore an invalidated one', async () => {
  const t = createHarness(convexTest);
  const now = Date.now();
  const newer = { ...callback, text: 'Newer text.' };
  const store = (templates: UtilityTemplate[], fetchedAt: number) => t.mutation(internal.messaging.templateCache.store, { businessAccountId, templates, fetchedAt });

  await store([newer], now);
  await store([callback], now - 10);
  expect(await served(t)).toEqual({ templates: [newer], fetchedAt: now });

  vi.setSystemTime(now + 5);
  await t.mutation(internal.messaging.templateCache.invalidate, { businessAccountId });
  expect(await served(t)).toBeNull();
  await store([callback], now + 1); // a read that started before the invalidation
  await store([callback], now + 5);
  expect(await served(t)).toBeNull();
  expect(await cachedRows(t)).toMatchObject([{ templates: [], invalidatedAt: now + 5 }]);

  await store([newer], now + 6);
  expect(await served(t)).toEqual({ templates: [newer], fetchedAt: now + 6 });

  // The same list again only moves fetchedAt forward.
  await store([newer], now + 7);
  expect(await served(t)).toEqual({ templates: [newer], fetchedAt: now + 7 });

  // An oversized read that started before the stored list leaves it alone; a newer one clears it.
  await t.mutation(internal.messaging.templateCache.invalidate, { businessAccountId, fetchedAt: now + 6 });
  expect(await served(t)).toEqual({ templates: [newer], fetchedAt: now + 7 });
  vi.setSystemTime(now + 9);
  await t.mutation(internal.messaging.templateCache.invalidate, { businessAccountId, fetchedAt: now + 8 });
  expect(await served(t)).toBeNull();

  // Invalidating an account with no row still blocks an in-flight older read.
  await t.mutation(internal.messaging.templateCache.invalidate, { businessAccountId: '999' });
  await t.mutation(internal.messaging.templateCache.store, { businessAccountId: '999', templates: [callback], fetchedAt: now });
  expect(await t.query(internal.messaging.templateCache.read, { businessAccountId: '999' })).toBeNull();
});

it('returns the fetched list even when the cache write fails', async () => {
  const t = createHarness(convexTest);
  const failingWrite = () => Promise.reject(new Error('database unavailable'));
  for (const templates of [[callback], Array.from({ length: 300 }, (_, i) => ({ name: `t${i}`, language: 'th', text: 'ก'.repeat(1000) }))]) {
    expect(await t.action(ctx => utilityTemplates({ ...ctx, runMutation: failingWrite } as typeof ctx, env, { fresh: true, fetchTemplates: async () => templates })))
      .toEqual(templates);
  }
});

it('invalidates on template errors 132000, 132001, 132015 and 132016 only', () => {
  for (const code of [132000, 132001, 132015, 132016]) expect(templateUnavailable(new FollowUpProviderError('x', code))).toBe(true);
  for (const code of [131026, 132005, undefined]) expect(templateUnavailable(new FollowUpProviderError('x', code))).toBe(false);
  expect(templateUnavailable(Object.assign(new Error('x'), { code: 132001 }))).toBe(false);
});

async function whatsappFollowUp(templates: object[] = [{ ...callback, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: callback.text }] }]) {
  vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'wa-tok');
  vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'phone-1');
  vi.stubEnv('WHATSAPP_BUSINESS_ACCOUNT_ID', businessAccountId);
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const { sessionId, eventId } = await acceptTestEvent(t, 'whatsapp', { eventKey: 'message:wa-old', recipient: '66812345678', accountId: 'phone-1', eventType: 'message' });
  const replyToMessageId = (await t.run(ctx => ctx.db.get(eventId)))?.userMessageId;
  if (!sessionId || !replyToMessageId) throw new Error('Missing test turn');
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  const graph = { templates, send: (): Response => Response.json({ messages: [{ id: 'wamid.sent' }] }) };
  const fetch = vi.fn<typeof globalThis.fetch>(async input => String(input).includes('/message_templates') ? Response.json({ data: graph.templates }) : graph.send());
  vi.stubGlobal('fetch', fetch);
  const calls = (kind: 'templates' | 'sends') => fetch.mock.calls.filter(([input]) => String(input).includes('/message_templates') === (kind === 'templates')).length;
  const send = (requestId: string, template: { name: string; language: string } | null = { name: 'callback', language: 'en' }) =>
    owner.action(api.messaging.adminReply.sendFollowUp, { sessionId, requestId, replyToMessageId, content: callback.text, ...(template ? { template } : {}) });
  const attempt = (requestId: string) => t.run(ctx => ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', requestId)).unique());
  return { t, owner, sessionId, graph, calls, send, attempt };
}

it('serves options from the stored list but checks the live list once on every send', async () => {
  const { owner, sessionId, graph, calls, send, attempt } = await whatsappFollowUp();
  expect(await owner.action(api.messaging.adminReply.followUpOptions, { sessionId })).toEqual({ mode: 'utility', templates: [callback] });
  expect(await owner.action(api.messaging.adminReply.followUpOptions, { sessionId })).toEqual({ mode: 'utility', templates: [callback] });
  expect(calls('templates')).toBe(1);

  // Meta recategorized the template as MARKETING since the options were loaded: the live check refuses it.
  graph.templates = [{ ...callback, status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: callback.text }] }];
  await expect(send('wa-recategorized')).rejects.toThrow('The approved template changed');
  expect([calls('templates'), calls('sends')]).toEqual([2, 0]);
  expect(await owner.action(api.messaging.adminReply.followUpOptions, { sessionId })).toEqual({ mode: 'utility', templates: [] });
  expect(calls('templates')).toBe(2);

  // No template chosen: refused before any Graph read.
  await expect(send('wa-no-template', null)).rejects.toThrow('The approved template changed');
  expect(calls('templates')).toBe(2);

  graph.templates = [{ ...callback, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: callback.text }] }];
  await send('wa-ok');
  expect([calls('templates'), calls('sends')]).toEqual([3, 1]);
  expect(await attempt('wa-ok')).toMatchObject({ status: 'sent' });
});

it('closes the attempt first and drops the stored list when Meta reports the template paused', async () => {
  const { owner, sessionId, graph, calls, send, attempt, t } = await whatsappFollowUp();
  await owner.action(api.messaging.adminReply.followUpOptions, { sessionId });
  graph.send = () => Response.json({ error: { code: 132015, message: 'Template is paused' } }, { status: 400 });
  await expect(send('wa-paused')).rejects.toThrow(/WhatsApp returned HTTP 400\..*Meta code 132015/);
  expect(await attempt('wa-paused')).toMatchObject({ status: 'failed' });
  expect(await served(t)).toBeNull();
  vi.setSystemTime(Date.now() + 1);
  await owner.action(api.messaging.adminReply.followUpOptions, { sessionId });
  expect(calls('templates')).toBe(3);
});

it('still closes the attempt when invalidating the stored list fails', async () => {
  const { send, attempt, graph } = await whatsappFollowUp();
  graph.send = () => Response.json({ error: { code: 132000, message: 'Number of parameters does not match' } }, { status: 400 });
  invalidation.fail = true;
  await expect(send('wa-param-mismatch')).rejects.toThrow(/WhatsApp returned HTTP 400\..*Meta code 132000/);
  expect(await attempt('wa-param-mismatch')).toMatchObject({ status: 'failed' });
});
