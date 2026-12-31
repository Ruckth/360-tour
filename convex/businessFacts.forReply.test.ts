// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import { createHarness } from './testing/harness';
import { asTestOwner } from './testing/staff.test-support';

/* “Answer…” in the reply box's Insert menu (363). */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const chats = await t.run(async ctx => {
    const villa = (slug: string, name: string, status: 'active' | 'draft' = 'active') => ctx.db.insert('properties', {
      name, slug, tagline: '', description: '', area: 120, pricePerNight: 1000, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, images: [],
      directDiscountPercent: 0, amenities: [], tourRoomIds: [], status,
    });
    const sala = await villa('sala', 'Villa Sala');
    const lotus = await villa('lotus', 'Villa Lotus');
    const fact = (title: string, body: string, updatedAt: number, propertyId?: typeof sala, status: 'approved' | 'draft' | 'archived' = 'approved') =>
      ctx.db.insert('businessFacts', { title, body, searchText: `${title} words`, source: 'Owner', propertyId, status,
        revision: 1, createdAt: 1, updatedAt, createdByAdminEmail: OWNER.email, updatedByAdminEmail: OWNER.email });
    await fact('Parking', 'Free parking beside the villa.', 1);
    await fact('Pool', 'The pool is open all day.', 2);
    await fact('Pool', 'The Sala pool is heated.', 3, sala);
    await fact('Pool', 'The Lotus pool is salt water.', 4, lotus);
    await fact('Draft', 'Not checked yet.', 5, undefined, 'draft');
    await fact('Old', 'No longer true.', 6, undefined, 'archived');
    // Not published: its fact on a general subject shows nowhere, and takes no general fact's place.
    await fact('Parking', 'The Hidden villa opens in March.', 7, await villa('hidden', 'Villa Not Yet Announced', 'draft'));
    const chat = (propertySlug?: string) => ctx.db.insert('conversations', { channel: 'line', propertySlug, createdAt: 1, adminSearchText: '' });
    return { sala: await chat('sala'), anywhere: await chat(), hidden: await chat('hidden'), gone: await chat('no-such-villa') };
  });
  return { t, owner, ...chats };
}

const bodies = (answers: { facts: { body: string }[] }) => answers.facts.map(fact => fact.body);

describe('answers staff may insert', () => {
  it('gives only approved facts; in a villa’s chat that villa’s fact stands for the general one and no other villa’s shows', async () => {
    const fx = await setup();
    const sala = await fx.owner.query(api.concierge.businessFacts.forReply, { sessionId: fx.sala });
    expect(bodies(sala)).toEqual(['The Sala pool is heated.', 'Free parking beside the villa.']);
    expect(sala.facts[0]).toMatchObject({ title: 'Pool', villa: 'Villa Sala', terms: 'Pool words' });
    expect(sala.more).toBe(false);
    expect(bodies(await fx.owner.query(api.concierge.businessFacts.forReply, { sessionId: fx.anywhere })))
      .toEqual(['The Lotus pool is salt water.', 'The Sala pool is heated.', 'The pool is open all day.', 'Free parking beside the villa.']);
  });

  it('never offers the facts of a villa guests can’t see: not in a chat about another, about none or about itself', async () => {
    const fx = await setup();
    for (const sessionId of [fx.anywhere, fx.sala, fx.hidden, fx.gone]) {
      const said = await fx.owner.query(api.concierge.businessFacts.forReply, { sessionId });
      expect(JSON.stringify(said)).not.toMatch(/opens in March|Not Yet Announced/);
      expect(bodies(said)).toContain('Free parking beside the villa.');
    }
  });

  it('is only for someone who may answer chats', async () => {
    const fx = await setup();
    const stranger = fx.t.withIdentity({ email: 'guest@example.com', emailVerified: true, tokenIdentifier: 'issuer|guest' });
    await expect(stranger.query(api.concierge.businessFacts.forReply, { sessionId: fx.sala })).rejects.toThrow();
  });
});
