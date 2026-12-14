// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { asAdmin, createHarness } from '../testing/harness';
import { acceptTestEvent } from '../testing/turn.test-support';
import { TEMPLATE_CACHE_TTL_MS, utilityTemplates } from './templateCache';
import type { UtilityTemplate } from './followUpDelivery';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T06:00:00Z')); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const env = { WHATSAPP_BUSINESS_ACCOUNT_ID: '123456' };
const callback: UtilityTemplate = { name: 'callback', language: 'en', text: 'Your request is ready.' };
const cachedRows = (t: ReturnType<typeof createHarness>) => t.run(ctx => ctx.db.query('whatsappTemplateCache').collect());

it('serves the stored list for 15 minutes, then refreshes it from Graph', async () => {
  const t = createHarness(convexTest);
  const fetchTemplates = vi.fn(async () => [callback]);
  const read = (fresh?: boolean) => t.action(ctx => utilityTemplates(ctx, env, { fetchTemplates, fresh }));

  expect(await read()).toEqual([callback]);
  expect(await read()).toEqual([callback]);
  expect(fetchTemplates).toHaveBeenCalledTimes(1);
  expect(await cachedRows(t)).toMatchObject([{ businessAccountId: '123456', templates: [callback], fetchedAt: Date.now() }]);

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

it('stores nothing without a business account or for an oversized list', async () => {
  const t = createHarness(convexTest);
  const fetchTemplates = vi.fn(async () => [callback]);
  await t.action(ctx => utilityTemplates(ctx, {}, { fetchTemplates }));
  await t.action(ctx => utilityTemplates(ctx, {}, { fetchTemplates }));
  expect(fetchTemplates).toHaveBeenCalledTimes(2);

  const many = Array.from({ length: 300 }, (_, i) => ({ name: `t${i}`, language: 'th', text: 'ก'.repeat(1000) }));
  expect(await t.action(ctx => utilityTemplates(ctx, env, { fetchTemplates: async () => many }))).toHaveLength(300);
  expect(await cachedRows(t)).toEqual([]);
});

it('reads Graph once across options and send, and drops the list when Meta reports the template paused', async () => {
  vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'wa-tok');
  vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'phone-1');
  vi.stubEnv('WHATSAPP_BUSINESS_ACCOUNT_ID', '123456');
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const { sessionId, eventId } = await acceptTestEvent(t, 'whatsapp', { eventKey: 'message:wa-old', recipient: '66812345678', accountId: 'phone-1', eventType: 'message' });
  const replyToMessageId = (await t.run(ctx => ctx.db.get(eventId)))?.userMessageId;
  if (!sessionId || !replyToMessageId) throw new Error('Missing test turn');
  vi.setSystemTime(Date.now() + 2 * 86_400_000);

  const graph = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).includes('/message_templates')) {
      return Response.json({ data: [{ ...callback, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: callback.text }] }] });
    }
    expect(JSON.parse(String(init?.body))).toMatchObject({ type: 'template', template: { name: 'callback', language: { code: 'en' } } });
    return Response.json({ error: { code: 132015, message: 'Template is paused' } }, { status: 400 });
  });
  vi.stubGlobal('fetch', graph);
  const templateReads = () => graph.mock.calls.filter(([input]) => String(input).includes('/message_templates')).length;

  expect(await owner.action(api.messaging.adminReply.followUpOptions, { sessionId })).toEqual({ mode: 'utility', templates: [callback] });
  expect(await owner.action(api.messaging.adminReply.followUpOptions, { sessionId })).toEqual({ mode: 'utility', templates: [callback] });
  expect(templateReads()).toBe(1);

  await expect(owner.action(api.messaging.adminReply.sendFollowUp, {
    sessionId, requestId: 'wa-paused', replyToMessageId, content: callback.text, template: { name: 'callback', language: 'en' },
  })).rejects.toThrow(/WhatsApp returned HTTP 400\..*Meta code 132015/);
  expect(templateReads()).toBe(1);
  expect(await cachedRows(t)).toEqual([]);

  await owner.action(api.messaging.adminReply.followUpOptions, { sessionId });
  expect(templateReads()).toBe(2);
});
