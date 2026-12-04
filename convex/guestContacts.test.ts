// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
async function fixture() {
  const t = convexTest(schema, modules);
  const email = 'origin@example.com';
  const create = (email: string, phone?: string) => t.run(ctx => ctx.db.insert('customers', {
    name: 'Guest', email, emailNormalized: email, phone, phoneDigits: phone?.replace(/\D/g, ''),
    createdBy: 'desk', createdAt: 1, updatedAt: 1, revision: 0,
  }));
  const id = await create(email);
  const identity = { tokenIdentifier: 'issuer|guest', subject: 'guest', emailVerified: true, email };
  const guest = t.withIdentity(identity);
  await guest.mutation(api.pos.guestAccount.claim, {});
  return { t, id, guest, identity, create };
}

describe('verified guest contact changes', () => {
  it('binds the change to the initiating sign-in and its verified replacement email', async () => {
    const { t, guest, id, identity } = await fixture();
    const email = 'new@example.com';
    const { id: expectedChangeId } = await guest.mutation(api.pos.guestContacts.start, { kind: 'email' });
    const changed = t.withIdentity({ ...identity, email });
    const stranger = t.withIdentity({ ...identity, email, subject: 'other', tokenIdentifier: 'issuer|other' });
    const unverified = t.withIdentity({ ...identity, email, emailVerified: false });
    await expect(stranger.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: email })).rejects.toThrow();
    await expect(unverified.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: email })).rejects.toThrow();
    expect((await t.run(ctx => ctx.db.get(id)))?.email).toBe(identity.email);
    await changed.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: email });
    expect(await changed.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'linked', email });
    expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked' });
    expect(await changed.query(api.pos.guestContacts.pending, {})).toBeNull();
    expect((await t.run(ctx => ctx.db.get(id)))?.emailNormalized).toBe(email);
  });

  it('refuses a replaced request or a new ambiguity at the original address', async () => {
    const { t, guest, identity, create } = await fixture();
    const email = 'new@example.com';
    const first = await guest.mutation(api.pos.guestContacts.start, { kind: 'email' });
    const second = await guest.mutation(api.pos.guestContacts.start, { kind: 'email' });
    const changed = t.withIdentity({ ...identity, email });
    await guest.mutation(api.pos.guestContacts.cancel, { expectedChangeId: first.id });
    expect(await changed.query(api.pos.guestContacts.pending, {})).toMatchObject({ id: second.id, target: email });
    await expect(changed.mutation(api.pos.guestContacts.confirm, { expectedChangeId: first.id, expectedTarget: email })).rejects.toThrow(/Review the current contact change/);
    await create(identity.email);
    await expect(changed.mutation(api.pos.guestContacts.confirm, { expectedChangeId: second.id, expectedTarget: email })).rejects.toThrow(/Your guest record changed/);
  });

  it('leaves the original contact in place for a phone collision or an intervening staff edit', async () => {
    const { t, guest, identity, id, create } = await fixture();
    await create('other@example.com', '0812345678');
    const phone = '+66812345678';
    const verified = t.withIdentity({ ...identity, phoneNumber: phone, phoneNumberVerified: true });
    const { id: expectedChangeId } = await guest.mutation(api.pos.guestContacts.start, { kind: 'phone' });
    await expect(verified.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: phone })).rejects.toThrow();
    await create('uk@example.com', '+44 (0)20 7946 0958');
    const uk = t.withIdentity({ ...identity, phoneNumber: '+442079460958', phoneNumberVerified: true });
    await expect(uk.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: '+442079460958' })).rejects.toThrow();
    await t.run(ctx => ctx.db.patch(id, { revision: 1 }));
    expect(await verified.query(api.pos.guestContacts.pending, {})).toBeNull();
    expect((await t.run(ctx => ctx.db.get(id)))?.phone).toBeUndefined();
  });
});
