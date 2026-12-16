import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { PARTNER_INVITE_TTL_MS } from './auth/private/partnerAccess';

const modules = import.meta.glob('./**/*.ts');
const NOW = Date.parse('2026-12-15T03:00:00Z');
/** A valid Thai ID (check digit 8) and a valid company tax ID (check digit 1). */
const THAI_ID = '1102012345678';
const COMPANY_ID = '0105536000011';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv('PARTNER_PORTAL_ENABLED', 'true');
  vi.stubEnv('SITE_URL', 'https://resort.example');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { reason?: string; code?: string } }).data?.reason ?? (error as { data?: { code?: string } }).data?.code ?? String(error);
  }
  return 'ok';
};

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const campaignId = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  const partner = (slug: string, extra: { contactEmail?: string; contactPhone?: string } = {}) =>
    owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: `Partner ${slug}`, slug, campaignId, ...extra });
  const invite = (affiliateId: Id<'marketingAffiliates'>) =>
    owner.mutation(api.marketing.commands.createPartnerInvite.createPartnerInvite, { affiliateId });
  const tokenOf = (url: string) => url.split('/partners/join/')[1]!;
  const signIn = (name: string, extra: Record<string, unknown> = {}) => t.withIdentity({ tokenIdentifier: `issuer|${name}`, subject: name, ...extra });
  const affiliate = (id: Id<'marketingAffiliates'>) => t.run(ctx => ctx.db.get(id));
  return { t, owner, campaignId, partner, invite, tokenOf, signIn, affiliate };
}

describe('partner sign-in', () => {
  it('is closed while the switch is off: no claim, no portal data, no invites', async () => {
    const { partner, invite, tokenOf, signIn, t } = await setup();
    const id = await partner('anna');
    const { url } = await invite(id);
    vi.stubEnv('PARTNER_PORTAL_ENABLED', '');
    const anna = signIn('anna');
    expect(await t.query(api.auth.partners.available, {})).toBe(false);
    expect(await anna.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'unavailable' });
    expect(await reasonOf(anna.mutation(api.auth.partners.claim, { token: tokenOf(url) }))).toBe('unavailable');
    expect(await reasonOf(invite(id))).toBe('refused');
    vi.stubEnv('PARTNER_PORTAL_ENABLED', 'true');
    await anna.mutation(api.auth.partners.claim, { token: tokenOf(url) });
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).name).toBe('Partner anna');
    vi.stubEnv('PARTNER_PORTAL_ENABLED', 'false');
    expect(await reasonOf(anna.query(api.marketing.partnerProfiles.me, {}))).toBe('refused');
    expect(await reasonOf(anna.mutation(api.marketing.partnerProfiles.setLocale, { locale: 'en' }))).toBe('refused');
  });

  it('claims with a one-time token stored only as a hash, valid 14 days', async () => {
    const { t, partner, invite, tokenOf, signIn, affiliate } = await setup();
    const id = await partner('anna');
    const { url, expiresAt } = await invite(id);
    expect(url).toMatch(/^https:\/\/resort\.example\/partners\/join\/[A-Za-z0-9_-]{43}$/);
    expect(expiresAt).toBe(NOW + PARTNER_INVITE_TTL_MS);
    expect((await affiliate(id))?.portal).toBe('invited');
    const token = tokenOf(url);
    const stored = await t.run(ctx => ctx.db.query('partnerInvites').collect());
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(token);

    const anna = signIn('anna');
    expect(await reasonOf(anna.mutation(api.auth.partners.claim, { token: 'x'.repeat(43) }))).toBe('invite_invalid');
    expect(await reasonOf(anna.mutation(api.auth.partners.claim, { token: 'short' }))).toBe('invite_invalid');
    expect(await anna.mutation(api.auth.partners.claim, { token })).toEqual({ partnerName: 'Partner anna' });
    // Idempotent for the same sign-in.
    expect(await anna.mutation(api.auth.partners.claim, { token })).toEqual({ partnerName: 'Partner anna' });
    expect(await anna.mutation(api.auth.partners.claim, {})).toEqual({ partnerName: 'Partner anna' });
    expect(await anna.query(api.auth.partners.status, {})).toEqual({ state: 'linked', partnerName: 'Partner anna' });
    expect((await affiliate(id))?.portal).toBe('active');
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toEqual([expect.objectContaining({ affiliateId: id, linkedVia: 'invite', subject: 'anna' })]);
    expect(await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'partnerAccount')).collect()))
      .toEqual([expect.objectContaining({ kind: 'linked', after: { affiliateId: id, linkedVia: 'invite' } })]);

    // Used: another sign-in can't reuse it.
    expect(await reasonOf(signIn('other').mutation(api.auth.partners.claim, { token }))).toBe('invite_used');
  });

  it('refuses expired links, archived partners and a partner who already has a sign-in', async () => {
    const { owner, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    const expired = tokenOf((await invite(id)).url);
    vi.setSystemTime(NOW + PARTNER_INVITE_TTL_MS);
    expect(await reasonOf(signIn('anna').mutation(api.auth.partners.claim, { token: expired }))).toBe('invite_expired');

    // A new link revokes the older open one.
    const first = tokenOf((await invite(id)).url);
    const second = tokenOf((await invite(id)).url);
    expect(await reasonOf(signIn('anna').mutation(api.auth.partners.claim, { token: first }))).toBe('invite_invalid');
    await signIn('anna').mutation(api.auth.partners.claim, { token: second });
    expect(await reasonOf(invite(id))).toBe('refused');

    // The same sign-in can't take a second partner; a second sign-in can't take this one.
    const ben = await partner('ben');
    const benToken = tokenOf((await invite(ben)).url);
    expect(await reasonOf(signIn('anna').mutation(api.auth.partners.claim, { token: benToken }))).toBe('bound_elsewhere');
    // After Remove sign-in, a new link binds a new sign-in.
    await owner.mutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount, { affiliateId: id, reason: 'Phone lost' });
    const again = tokenOf((await invite(id)).url);
    expect(await signIn('anna-new').mutation(api.auth.partners.claim, { token: again })).toEqual({ partnerName: 'Partner anna' });

    const dee = await partner('dee');
    const deeToken = tokenOf((await invite(dee)).url);
    await owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: dee, status: 'archived' });
    expect(await reasonOf(signIn('dee').mutation(api.auth.partners.claim, { token: deeToken }))).toBe('archived');
  });

  it('claims by a verified email or phone matching exactly one invited partner', async () => {
    const { t, owner, partner, invite, signIn } = await setup();
    const anna = await partner('anna', { contactEmail: 'Anna@Example.com', contactPhone: '081 234 5678' });
    expect((await t.run(ctx => ctx.db.get(anna)))?.contactPhone).toBe('+66812345678');
    // Not invited yet: nothing to claim.
    const byEmail = signIn('a', { email: 'anna@example.com', emailVerified: true });
    expect(await byEmail.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'not_found' });
    await invite(anna);
    // Unverified email and phone never match.
    expect(await signIn('u', { email: 'anna@example.com', emailVerified: false }).query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'not_found' });
    expect(await reasonOf(signIn('u2', { phoneNumber: '+66812345678', phoneNumberVerified: false }).mutation(api.auth.partners.claim, {}))).toBe('not_found');
    expect(await byEmail.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'claimable', partnerName: 'Partner anna' });

    const byPhone = signIn('p', { phoneNumber: '+66 81 234 5678', phoneNumberVerified: true });
    expect(await byPhone.mutation(api.auth.partners.claim, {})).toEqual({ partnerName: 'Partner anna' });
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toEqual([expect.objectContaining({ linkedVia: 'phone' })]);
    // Taken now: the email sign-in is told so.
    expect(await byEmail.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'taken' });
    expect(await reasonOf(byEmail.mutation(api.auth.partners.claim, {}))).toBe('taken');

    // Two invited partners share an email: ambiguous, refused.
    const b1 = await partner('shared-one', { contactEmail: 'desk@example.com' });
    const b2 = await partner('shared-two', { contactEmail: 'desk@example.com' });
    await invite(b1);
    await invite(b2);
    const desk = signIn('desk', { email: 'desk@example.com', emailVerified: true });
    expect(await desk.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'ambiguous' });
    expect(await reasonOf(desk.mutation(api.auth.partners.claim, {}))).toBe('ambiguous');
    // Revoking one invite leaves exactly one.
    await owner.mutation(api.marketing.commands.revokePartnerInvite.revokePartnerInvite, { affiliateId: b2 });
    expect((await t.run(ctx => ctx.db.get(b2)))?.portal).toBe('off');
    expect(await desk.mutation(api.auth.partners.claim, {})).toEqual({ partnerName: 'Partner shared-one' });
  });

  it('unlinks: the portal refuses the old sign-in at once', async () => {
    const { t, owner, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    const anna = signIn('anna');
    await anna.mutation(api.auth.partners.claim, { token: tokenOf((await invite(id)).url) });
    expect(await reasonOf(owner.mutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount, { affiliateId: id, reason: ' ' }))).toBe('refused');
    await owner.mutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount, { affiliateId: id, reason: 'Left the company' });
    expect(await anna.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'not_found' });
    expect(await reasonOf(anna.query(api.marketing.partnerProfiles.me, {}))).toBe('refused');
    expect((await t.run(ctx => ctx.db.get(id)))?.portal).toBe('off');
    const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'partnerAccount')).collect());
    expect(history.map(row => [row.kind, row.reason])).toEqual([['linked', undefined], ['unlinked', 'Left the company']]);
  });

  it('builders refuse without a binding, for an archived partner and when the portal was turned off', async () => {
    const { t, owner, partner, invite, tokenOf, signIn } = await setup();
    expect(await reasonOf(t.query(api.marketing.partnerProfiles.me, {}))).toBe('not_authenticated');
    expect(await reasonOf(signIn('nobody').query(api.marketing.partnerProfiles.me, {}))).toBe('refused');
    const id = await partner('anna');
    const anna = signIn('anna');
    await anna.mutation(api.auth.partners.claim, { token: tokenOf((await invite(id)).url) });
    await t.run(ctx => ctx.db.patch(id, { portal: 'off' }));
    expect(await reasonOf(anna.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 0 }))).toBe('refused');
    expect(await anna.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'removed' });
    await t.run(ctx => ctx.db.patch(id, { portal: 'active' }));
    await owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: id, status: 'archived' });
    expect(await reasonOf(anna.query(api.marketing.partnerProfiles.me, {}))).toBe('refused');
    expect(await anna.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'archived' });
  });
});

describe('partner claim edge cases', () => {
  const inviteOf = (t: Awaited<ReturnType<typeof setup>>['t'], affiliateId: Id<'marketingAffiliates'>) =>
    t.run(ctx => ctx.db.query('partnerInvites').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).order('desc').first());

  it('finds the invited partner among many outside the portal that share the email', async () => {
    const { partner, invite, signIn } = await setup();
    for (let i = 0; i < 6; i++) await partner(`old-${i}`, { contactEmail: 'shared@example.com' });
    const invited = await partner('invited', { contactEmail: 'shared@example.com' });
    await invite(invited);
    const me = signIn('shared', { email: 'shared@example.com', emailVerified: true });
    expect(await me.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'claimable', partnerName: 'Partner invited' });
    expect(await me.mutation(api.auth.partners.claim, {})).toEqual({ partnerName: 'Partner invited' });
  });

  it('closes the email and phone route when the invite has expired, until the owner resends it', async () => {
    const { partner, invite, signIn } = await setup();
    const id = await partner('anna', { contactPhone: '0812345678' });
    await invite(id);
    vi.setSystemTime(NOW + PARTNER_INVITE_TTL_MS);
    const byPhone = signIn('p', { phoneNumber: '+66812345678', phoneNumberVerified: true });
    expect(await byPhone.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'not_found' });
    expect(await reasonOf(byPhone.mutation(api.auth.partners.claim, {}))).toBe('not_found');
    await invite(id);
    expect(await byPhone.query(api.auth.partners.status, {})).toEqual({ state: 'unlinked', reason: 'claimable', partnerName: 'Partner anna' });
    expect(await byPhone.mutation(api.auth.partners.claim, {})).toEqual({ partnerName: 'Partner anna' });
  });

  it('refuses a second sign-in the open link left over after an email claim', async () => {
    const { t, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna', { contactEmail: 'anna@example.com' });
    const token = tokenOf((await invite(id)).url);
    await signIn('anna', { email: 'anna@example.com', emailVerified: true }).mutation(api.auth.partners.claim, {});
    expect((await inviteOf(t, id))?.usedAt).toBeUndefined();
    expect(await reasonOf(signIn('stranger').mutation(api.auth.partners.claim, { token }))).toBe('taken');
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toEqual([expect.objectContaining({ subject: 'anna', linkedVia: 'email' })]);
  });

  it('lets a linked sign-in reopen its own expired or used link without spending or binding anything', async () => {
    const { t, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna', { contactEmail: 'anna@example.com' });
    const leftover = tokenOf((await invite(id)).url);
    const anna = signIn('anna', { email: 'anna@example.com', emailVerified: true });
    await anna.mutation(api.auth.partners.claim, {});
    vi.setSystemTime(NOW + PARTNER_INVITE_TTL_MS + 1);
    expect(await anna.mutation(api.auth.partners.claim, { token: leftover })).toEqual({ partnerName: 'Partner anna' });
    expect((await inviteOf(t, id))?.usedAt).toBeUndefined();

    const ben = await partner('ben');
    const benToken = tokenOf((await invite(ben)).url);
    const benSignIn = signIn('ben');
    await benSignIn.mutation(api.auth.partners.claim, { token: benToken });
    const used = (await inviteOf(t, ben))?.usedAt;
    expect(used).toBe(NOW + PARTNER_INVITE_TTL_MS + 1);
    vi.setSystemTime(NOW + 2 * PARTNER_INVITE_TTL_MS);
    expect(await benSignIn.mutation(api.auth.partners.claim, { token: benToken })).toEqual({ partnerName: 'Partner ben' });
    expect((await inviteOf(t, ben))?.usedAt).toBe(used);
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toHaveLength(2);
  });

  it('previews a join link for a signed-in visitor without spending it: the name and validity only', async () => {
    const { t, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    const token = tokenOf((await invite(id)).url);
    const visitor = signIn('owner-browser');
    const preview = (who: typeof visitor, value = token) => who.query(api.auth.partners.invitePreview, { token: value });
    expect(await reasonOf(t.query(api.auth.partners.invitePreview, { token }))).toBe('not_authenticated');
    expect(await preview(visitor)).toEqual({ valid: true, partnerName: 'Partner anna' });
    expect(await preview(visitor)).toEqual({ valid: true, partnerName: 'Partner anna' });
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toEqual([]);
    expect((await inviteOf(t, id))?.usedAt).toBeUndefined();
    for (const wrong of ['x'.repeat(43), 'short']) expect(await preview(visitor, wrong)).toEqual({ valid: false });
    vi.stubEnv('PARTNER_PORTAL_ENABLED', '');
    expect(await preview(visitor)).toEqual({ valid: false });
    vi.stubEnv('PARTNER_PORTAL_ENABLED', 'true');
    vi.setSystemTime(NOW + PARTNER_INVITE_TTL_MS);
    expect(await preview(visitor)).toEqual({ valid: false });
    vi.setSystemTime(NOW);
    // Still unspent: the right sign-in links with it, after which it previews as used.
    await signIn('anna').mutation(api.auth.partners.claim, { token });
    expect(await preview(visitor)).toEqual({ valid: false });
  });

  it('opens a join link only for a partner still invited', async () => {
    const { t, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    const token = tokenOf((await invite(id)).url);
    await t.run(ctx => ctx.db.patch(id, { portal: 'off' }));
    expect(await signIn('anna').query(api.auth.partners.invitePreview, { token })).toEqual({ valid: false });
    expect(await reasonOf(signIn('anna').mutation(api.auth.partners.claim, { token }))).toBe('invite_invalid');
    expect(await t.run(ctx => ctx.db.query('partnerAccounts').collect())).toEqual([]);
  });
});

describe('partner payout and tax details', () => {
  async function linked() {
    const ctx = await setup();
    const a = await ctx.partner('anna');
    const b = await ctx.partner('ben');
    const anna = ctx.signIn('anna');
    const ben = ctx.signIn('ben');
    await anna.mutation(api.auth.partners.claim, { token: ctx.tokenOf((await ctx.invite(a)).url) });
    await ben.mutation(api.auth.partners.claim, { token: ctx.tokenOf((await ctx.invite(b)).url) });
    return { ...ctx, a, b, anna, ben };
  }

  it('asks for terms, then payout, then tax, and keeps the accepted version', async () => {
    const { anna } = await linked();
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).needs).toEqual(['terms', 'payout', 'tax']);
    // Only the terms in force (the programme version, 0 = the default programme) can be accepted.
    const { version } = await anna.query(api.marketing.portal.terms, {});
    expect(version).toBe(0);
    for (const termsVersion of [1.5, 1, -1, 7])
      expect(await reasonOf(anna.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion })), String(termsVersion)).toBe('refused');
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).needs).toEqual(['terms', 'payout', 'tax']);
    await anna.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: version });
    const me = await anna.query(api.marketing.partnerProfiles.me, {});
    expect(me.terms).toEqual({ acceptedVersion: 0, acceptedAt: NOW });
    expect(me.needs).toEqual(['payout', 'tax']);
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'promptpay', id: '081-234-5521' } });
    await anna.mutation(api.marketing.partnerProfiles.setTax, { payee: 'nonresident', legalName: 'Anna Smith' });
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).needs).toEqual([]);
    await anna.mutation(api.marketing.partnerProfiles.setLocale, { locale: 'en' });
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).locale).toBe('en');
  });

  it('validates payout methods and Thai ID check digits', async () => {
    const { anna } = await linked();
    const payout = (method: Parameters<typeof anna.mutation<typeof api.marketing.partnerProfiles.setPayout>>[1]['method']) =>
      reasonOf(anna.mutation(api.marketing.partnerProfiles.setPayout, { method }));
    expect(await payout({ kind: 'promptpay', id: '+44 20 7946 0958' })).toBe('refused');
    expect(await payout({ kind: 'promptpay', id: '1102012345674' })).toBe('refused');
    expect(await payout({ kind: 'promptpay', id: THAI_ID })).toBe('ok');
    expect(await payout({ kind: 'bank', bank: '999', accountNo: '1234567890', accountName: 'Anna' })).toBe('refused');
    expect(await payout({ kind: 'bank', bank: '004', accountNo: '12345', accountName: 'Anna' })).toBe('refused');
    expect(await payout({ kind: 'bank', bank: '004', accountNo: '123-4-56789-0', accountName: ' ' })).toBe('refused');
    expect(await payout({ kind: 'wise', email: 'not-an-email' })).toBe('refused');
    expect(await payout({ kind: 'wise', email: 'Anna@Example.com' })).toBe('ok');
    const tax = (args: Parameters<typeof anna.mutation<typeof api.marketing.partnerProfiles.setTax>>[1]) => reasonOf(anna.mutation(api.marketing.partnerProfiles.setTax, args));
    expect(await tax({ payee: 'individual', legalName: 'Anna' })).toBe('refused');
    expect(await tax({ payee: 'individual', legalName: 'Anna', taxId: '1102012345674' })).toBe('refused');
    expect(await tax({ payee: 'company', legalName: 'Andaman Tours', taxId: COMPANY_ID, taxBranch: '12' })).toBe('refused');
    expect(await tax({ payee: 'company', legalName: 'Andaman Tours', taxId: '0-1055-36000-01-1' })).toBe('ok');
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).tax).toEqual({ payee: 'company', legalName: 'Andaman Tours', taxId: '0-1055-•••••-••-1', taxBranch: '00000', address: null });
    // Switching payee clears what no longer applies.
    expect(await tax({ payee: 'individual', legalName: 'Anna', taxId: THAI_ID, address: '1 Beach Rd' })).toBe('ok');
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).tax).toEqual({ payee: 'individual', legalName: 'Anna', taxId: '1-1020-•••••-••-8', taxBranch: null, address: '1 Beach Rd' });
  });

  it('never returns a tax ID or account number unmasked, to the partner or the owner', async () => {
    const { t, owner, a, anna } = await linked();
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'bank', bank: '004', accountNo: '123-4-56789-0', accountName: 'Anna Smith' } });
    await anna.mutation(api.marketing.partnerProfiles.setTax, { payee: 'individual', legalName: 'Anna Smith', taxId: THAI_ID });
    const me = await anna.query(api.marketing.partnerProfiles.me, {});
    expect(me.payout).toEqual({ kind: 'bank', bank: '004', accountNo: '···7890', accountName: 'Anna Smith' });
    const forOwner = await owner.query(api.marketing.partnerProfiles.forOwner, { affiliateId: a });
    expect(forOwner).toMatchObject({ enabled: true, portal: 'active', account: { linkedVia: 'invite', linkedAt: NOW }, invite: null, changedAt: NOW });
    for (const answer of [me, forOwner]) {
      const text = JSON.stringify(answer);
      expect(text).not.toContain(THAI_ID);
      expect(text).not.toContain('1234567890');
    }
    // History keeps masked values only.
    const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'partnerPayoutProfile')).collect());
    expect(JSON.stringify(history)).not.toContain(THAI_ID);
    expect(JSON.stringify(history)).not.toContain('1234567890');
    // PromptPay by ID and Wise are masked too.
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'promptpay', id: THAI_ID } });
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).payout).toEqual({ kind: 'promptpay', id: '1-1020-•••••-••-8' });
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'wise', email: 'anna@example.com' } });
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).payout).toEqual({ kind: 'wise', email: 'a•••@example.com' });
  });

  it('scopes every portal write to the signed-in partner', async () => {
    const { t, a, b, anna, ben } = await linked();
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'wise', email: 'anna@example.com' } });
    await ben.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 0 });
    const profiles = await t.run(ctx => ctx.db.query('partnerPayoutProfiles').collect());
    expect(profiles.map(p => [p.affiliateId, Boolean(p.method), p.termsVersion])).toEqual([[a, true, undefined], [b, false, 0]]);
    expect((await ben.query(api.marketing.partnerProfiles.me, {})).payout).toBeNull();
    // Tax details and language land on the signed-in partner only.
    await anna.mutation(api.marketing.partnerProfiles.setTax, { payee: 'individual', legalName: 'Anna Smith', taxId: THAI_ID });
    await anna.mutation(api.marketing.partnerProfiles.setLocale, { locale: 'zh' });
    expect(await ben.query(api.marketing.partnerProfiles.me, {})).toMatchObject({ name: 'Partner ben', tax: null, locale: null });
    expect(await anna.query(api.marketing.partnerProfiles.me, {})).toMatchObject({ name: 'Partner anna', tax: { legalName: 'Anna Smith' }, locale: 'zh' });
    expect(await t.run(async ctx => [(await ctx.db.get(a))?.locale ?? null, (await ctx.db.get(b))?.locale ?? null])).toEqual(['zh', null]);
    const after = await t.run(ctx => ctx.db.query('partnerPayoutProfiles').collect());
    expect(after.map(p => [p.affiliateId, p.legalName])).toEqual([[a, 'Anna Smith'], [b, undefined]]);
    // No portal endpoint accepts a partner id.
    await expect(anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'wise', email: 'x@example.com' }, affiliateId: b } as never)).rejects.toThrow();
    await expect(anna.mutation(api.marketing.partnerProfiles.setTax, { payee: 'nonresident', legalName: 'X', affiliateId: b } as never)).rejects.toThrow();
    await expect(anna.mutation(api.marketing.partnerProfiles.setLocale, { locale: 'en', affiliateId: b } as never)).rejects.toThrow();
    await expect(anna.query(api.marketing.partnerProfiles.me, { affiliateId: b } as never)).rejects.toThrow();
    expect((await ben.query(api.marketing.partnerProfiles.me, {})).locale).toBeNull();
  });

  it('records which sign-in changed the payout and tax details', async () => {
    const { t, owner, a, anna, signIn, invite, tokenOf } = await linked();
    const accountOf = () => t.run(async ctx => (await ctx.db.query('partnerAccounts').withIndex('by_affiliateId', q => q.eq('affiliateId', a)).unique())!._id);
    const first = await accountOf();
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'wise', email: 'anna@example.com' } });
    // The owner removes that sign-in and Anna links a new phone.
    await owner.mutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount, { affiliateId: a, reason: 'New phone' });
    const annaNew = signIn('anna-new-phone');
    await annaNew.mutation(api.auth.partners.claim, { token: tokenOf((await invite(a)).url) });
    const second = await accountOf();
    await annaNew.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'bank', bank: '004', accountNo: '1234567890', accountName: 'Anna Smith' } });
    await annaNew.mutation(api.marketing.partnerProfiles.setTax, { payee: 'nonresident', legalName: 'Anna Smith' });
    const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'partnerPayoutProfile')).collect());
    expect(history.map(row => [row.kind, row.actor])).toEqual([
      ['payout_changed', `partner:${a}/account:${first}`],
      ['payout_changed', `partner:${a}/account:${second}`],
      ['tax_changed', `partner:${a}/account:${second}`],
    ]);
    expect(first).not.toBe(second);
  });

  it('pauses the partner builders during maintenance', async () => {
    const { anna } = await linked();
    vi.stubEnv('ARCH_RESET_PAUSED', '1');
    await expect(anna.query(api.marketing.partnerProfiles.me, {})).rejects.toThrow('MAINTENANCE');
    await expect(anna.mutation(api.marketing.partnerProfiles.setLocale, { locale: 'en' })).rejects.toThrow('MAINTENANCE');
    await expect(anna.mutation(api.auth.partners.claim, {})).rejects.toThrow('MAINTENANCE');
    vi.stubEnv('ARCH_RESET_PAUSED', '0');
    expect((await anna.query(api.marketing.partnerProfiles.me, {})).name).toBe('Partner anna');
  });
});

describe('owner partner commands', () => {
  it('need the partners permission', async () => {
    const { t, owner, partner, invite } = await setup();
    const id = await partner('anna');
    for (const role of ['finance', 'marketer', 'viewer'] as const) {
      const email = `${role}@example.com`;
      await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email, role });
      const person = t.withIdentity({ emailVerified: true, email, tokenIdentifier: `issuer|${role}` });
      await person.mutation(api.marketing.access.claimInvite, {});
      expect(await reasonOf(person.mutation(api.marketing.commands.createPartnerInvite.createPartnerInvite, { affiliateId: id }))).toBe('not_authorized');
      expect(await reasonOf(person.mutation(api.marketing.commands.revokePartnerInvite.revokePartnerInvite, { affiliateId: id }))).toBe('not_authorized');
      expect(await reasonOf(person.mutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount, { affiliateId: id, reason: 'x' }))).toBe('not_authorized');
      // Viewers see the masked owner view without the legal name.
      expect(await person.query(api.marketing.partnerProfiles.forOwner, { affiliateId: id })).toMatchObject({ portal: 'off', tax: null });
    }
    await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager' });
    const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
    await manager.mutation(api.marketing.access.claimInvite, {});
    expect((await manager.mutation(api.marketing.commands.createPartnerInvite.createPartnerInvite, { affiliateId: id })).url).toContain('/partners/join/');
    expect((await invite(id)).url).toContain('/partners/join/');
  });

  it('hides partner personal details from roles without them', async () => {
    const { t, owner, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    await owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, {
      id, name: 'Partner anna', slug: 'anna', campaignId: (await t.run(ctx => ctx.db.get(id)))!.campaignId,
      contactPhone: '0812345678', lineId: '@Anna.Van', partnerType: 'driver', locale: 'th',
    });
    const anna = signIn('anna');
    await anna.mutation(api.auth.partners.claim, { token: tokenOf((await invite(id)).url) });
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'bank', bank: '014', accountNo: '1234567890', accountName: 'Anna Smith' } });
    await anna.mutation(api.marketing.partnerProfiles.setTax, { payee: 'individual', legalName: 'Anna Smith', taxId: THAI_ID, address: '1 Beach Rd' });
    await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email: 'viewer@example.com', role: 'viewer' });
    const viewer = t.withIdentity({ emailVerified: true, email: 'viewer@example.com', tokenIdentifier: 'issuer|viewer' });
    await viewer.mutation(api.marketing.access.claimInvite, {});
    const seen = await viewer.query(api.marketing.partnerProfiles.forOwner, { affiliateId: id });
    expect(seen?.tax).toEqual({ payee: 'individual', legalName: null, taxId: '1-1020-•••••-••-8', taxBranch: null, address: null });
    expect(seen?.payout).toEqual({ kind: 'bank', bank: '014', accountNo: '···7890', accountName: '' });
    const listed = await viewer.query(api.marketing.affiliates.listAffiliates, {});
    expect(listed.portalEnabled).toBe(true);
    expect(listed.rows[0]).toMatchObject({ partnerType: 'driver', portal: 'active', locale: 'th' });
    expect(listed.rows[0]).not.toHaveProperty('contactPhone');
    expect(listed.rows[0]).not.toHaveProperty('lineId');
    const full = await owner.query(api.marketing.affiliates.listAffiliates, {});
    expect(full.rows[0]).toMatchObject({ contactPhone: '+66812345678', lineId: '@anna.van' });
  });

  it('keeps partner sign-in and payout history to marketing roles, redacted for roles without personal data', async () => {
    const { t, owner, partner, invite, tokenOf, signIn } = await setup();
    const id = await partner('anna');
    const anna = signIn('anna', { email: 'anna@example.com', emailVerified: true });
    await anna.mutation(api.auth.partners.claim, { token: tokenOf((await invite(id)).url) });
    await anna.mutation(api.marketing.partnerProfiles.setPayout, { method: { kind: 'bank', bank: '014', accountNo: '1234567890', accountName: 'Anna Smith' } });
    const history = (who: typeof owner, entityType: string) =>
      who.query(api.settings.recordHistory.list, { entityType, paginationOpts: { numItems: 10, cursor: null } });

    // A desk manager has operations access but no marketing grant: refused, not shown unredacted.
    await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { email: 'desk@example.com', tokenIdentifier: 'issuer|desk', role: 'manager', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: 'system:test' });
    });
    const desk = t.withIdentity({ emailVerified: true, email: 'desk@example.com', tokenIdentifier: 'issuer|desk' });
    for (const entityType of ['partnerAccount', 'partnerPayoutProfile']) expect(await reasonOf(history(desk, entityType)), entityType).toBe('not_authorized');

    await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email: 'viewer@example.com', role: 'viewer' });
    const viewer = t.withIdentity({ emailVerified: true, email: 'viewer@example.com', tokenIdentifier: 'issuer|viewer' });
    await viewer.mutation(api.marketing.access.claimInvite, {});
    const payout = (await history(viewer, 'partnerPayoutProfile')).page;
    expect(payout.map(row => [row.kind, row.actor, row.after])).toEqual([['payout_changed', 'Staff', { method: { kind: 'bank', bank: '014', accountNo: '···7890' } }]]);
    const linked = (await history(viewer, 'partnerAccount')).page;
    expect(linked.map(row => [row.kind, row.actor])).toEqual([['linked', 'Staff']]);
    expect(JSON.stringify([payout, linked])).not.toMatch(/Anna Smith|anna@example\.com/);
    // The owner sees the holder's name (numbers stay masked in history).
    expect((await history(owner, 'partnerPayoutProfile')).page[0].after).toEqual({ method: { kind: 'bank', bank: '014', accountNo: '···7890', accountName: 'Anna Smith' } });
  });

  it('validates the new partner fields', async () => {
    const { owner, campaignId } = await setup();
    const save = (extra: Record<string, string>) => reasonOf(owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: 'X', slug: 'x', campaignId, ...extra }));
    expect(await save({ partnerType: 'pilot' })).toMatch(/partner type/);
    expect(await save({ contactPhone: 'call me' })).toMatch(/valid phone/);
    expect(await save({ lineId: 'has spaces in it' })).toMatch(/LINE ID/);
    expect(await save({ partnerType: 'creator', contactPhone: '+44 20 7946 0958', lineId: '@x' })).toBe('ok');
  });
});
