import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { normalizeSmsDestination } from '../shared/sms';
import { runtimeEnv } from '../lib/env';

type AccountChannel = 'line' | 'facebook' | 'instagram' | 'whatsapp' | 'email' | 'sms';
const CHANNELS: ReadonlySet<string> = new Set<AccountChannel>(['line', 'facebook', 'instagram', 'whatsapp', 'email', 'sms']);
type Env = Readonly<Record<string, string | undefined>>;

function accountKey(channel: AccountChannel, value: string) {
  const trimmed = value.trim();
  if (channel === 'email') return trimmed.toLowerCase();
  if (channel === 'sms') return normalizeSmsDestination(trimmed) ?? trimmed;
  return trimmed;
}

/**
 * `MESSAGING_ACCOUNT_PROPERTIES` maps a signed inbound account (LINE destination, Messenger page ID, Instagram
 * account ID, WhatsApp phone_number_id) or a configured resort address (email, SMS number) to a property slug:
 * `{"line":{"U…":"north-villa"},"whatsapp":{"1234":"south-villa"},"email":{"stay@north.example":"north-villa"}}`.
 * Unset, malformed or unmapped configuration states no property; it never guesses a resort.
 */
export function mappedPropertySlug(channel: AccountChannel, account: string | undefined, env: Env = runtimeEnv()): string | undefined {
  const raw = env.MESSAGING_ACCOUNT_PROPERTIES?.trim();
  if (!raw || !account?.trim()) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    console.warn('MESSAGING_ACCOUNT_PROPERTIES is not valid JSON; no resort is bound.');
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const accounts = (parsed as Record<string, unknown>)[channel];
  if (!CHANNELS.has(channel) || !accounts || typeof accounts !== 'object' || Array.isArray(accounts)) return undefined;
  const key = accountKey(channel, account);
  for (const [configured, slug] of Object.entries(accounts as Record<string, unknown>)) {
    if (accountKey(channel, configured) === key && typeof slug === 'string' && slug.trim()) return slug.trim();
  }
  return undefined;
}

/**
 * The property fields to add to a conversation reached through an authenticated channel account. An already
 * established property (the guest's own selection, staff assignment or SMS consent) is never replaced, and
 * the frozen callback promise is untouched: it is only computed when a later callback is accepted.
 */
export async function accountPropertyPatch(
  ctx: Pick<MutationCtx, 'runQuery'>,
  session: Pick<Doc<'conversations'>, 'propertyId' | 'propertySlug'> | null,
  channel: AccountChannel,
  account: string | undefined,
): Promise<Partial<Pick<Doc<'conversations'>, 'propertyId' | 'propertySlug'>>> {
  if (session?.propertyId || session?.propertySlug) return {};
  const slug = mappedPropertySlug(channel, account);
  if (!slug) return {};
  // Through the catalog's internal query, as inboxState reads callback hours, so messaging never imports catalog at runtime.
  return await ctx.runQuery(internal.catalog.adminProperties.activePropertyForAccount, { slug }) ?? {};
}
