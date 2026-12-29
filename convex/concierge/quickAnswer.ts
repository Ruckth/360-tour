import { api, internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { ActionCtx } from '../_generated/server';
import { readEnv } from '../lib/env';
import type { StaticSuggestionKey } from '../shared/chatSuggestions';
import { parseLineIntentFromPostback } from '../shared/conciergeCopy';
import { eventReplyLocale } from '../shared/conciergeLocale';
import { propertyMediaHost } from '../shared/imageUrls';
import { needsConcierge, quickAnswer } from '../shared/quickAnswers';
import { replyCardFromTool } from '../shared/replyCards';
import { createTurnId, emitConciergeTurnLog, recordStage, startTurnMetrics } from './metrics';
import type { ConciergeReply } from './generation';
import { listProperties } from './tools/property';

/** The chat-app menu buttons that ask the same as a website question chip. "Contact host" is a staff handoff instead. */
const MENU_QUESTIONS: Partial<Record<string, StaticSuggestionKey>> = { availability: 'availability', pricing: 'totalPrice', direct_booking: 'direct', tour: 'tour', airport: 'airport' };

/** A question the guest tapped, answered from current records without the AI; null when the concierge should answer. */
export async function tappedAnswer(ctx: Pick<ActionCtx, 'runQuery'>, event: Doc<'channelEvents'>): Promise<ConciergeReply | null> {
  const question = event.suggestion ?? MENU_QUESTIONS[parseLineIntentFromPostback(event.postbackData) ?? ''];
  const locale = eventReplyLocale(event) ?? 'en';
  if (!question || needsConcierge(question, locale)) return null;
  const metrics = startTurnMetrics(event.eventKey || createTurnId(), event.channel), startedAt = Date.now();
  const [villas, settings, massages] = await Promise.all([ctx.runQuery(api.catalog.properties.list, {}), ctx.runQuery(internal.settings.settings.effective, {}),
    // The five best matches, as the concierge's own service search gives; the link under them has the rest.
    question === 'spa' ? ctx.runQuery(internal.services.publicServices.browseForChat, { query: 'massage', limit: 5 }) : undefined]);
  const onSite = event.channel === 'web';
  const siteUrl = readEnv('SITE_URL') ?? 'https://tour.helpgueststay.com';
  const answer = quickAnswer(question, { villas, settings, locale, propertySlug: event.propertySlug, massages: massages?.services, pageUrl: siteUrl, ...(onSite ? {} : { siteUrl }) });
  if (!answer) return null;
  // Chat apps show the same villa cards the concierge's own price answer brings.
  const card = !onSite && question === 'totalPrice'
    ? replyCardFromTool({ name: 'list_properties', args: {}, result: await listProperties(villas) }, { siteUrl, locale, mediaHost: propertyMediaHost(readEnv('R2_PUBLIC_BASE_URL')) }) : undefined;
  recordStage(metrics, 'total', Date.now() - startedAt);
  emitConciergeTurnLog({ metrics, outcome: 'quick_answer', model: 'quick_answer' });
  return { response: answer.text, model: 'quick_answer', outcome: answer.outcome, ...(card ? { card } : {}) };
}
