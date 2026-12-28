import type { FunctionArgs } from 'convex/server';
import { api } from '../../convex/_generated/api';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import type { ReturnPart } from '../../convex/pos/private/returnPlan';
import { insertFixture } from '../../convex/testing/completeFixture.test-support';
import { voucherDesk } from './voucher-desk-fixture';

/*
 * Session packages at the desk, on the voucher desk (voucher-desk-fixture): two services with a therapist, a robe in two
 * sizes with stock, and packages made, sold, used, changed and given back through the public commands.
 */

const { adjust } = api.pos.commands.adjust;
const { savePackage } = api.commerce.packages;
const { addToOrder, useSession, sessionsFor, detail } = api.pos.packages;
type Edit = Pick<FunctionArgs<typeof adjust>, 'kind' | 'input'>;
type Product = FunctionArgs<typeof savePackage>;
const HOUR = 3_600_000;

export async function packageDesk() {
  const s = await voucherDesk();
  type Staff = typeof s.owner;
  const { main } = s.branches;
  await s.t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, sessionPackages: 'everyone', mixedPackages: 'everyone' } });
  });
  const { thai, oil, therapist, robe, small, large } = await s.t.run(async ctx => {
    const therapist = await ctx.db.insert('staff', { name: 'Mali', role: 'Therapist', color: '#abc', status: 'active', workingHours: [], breaks: [], createdAt: 1, updatedAt: 1 });
    const service = (slug: string, name: string, price: number) => ctx.db.insert('services', {
      slug, name, description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price, options: [{ durationMin: 60, price }, { durationMin: 90, price: price + 600_00 }],
      currency: 'THB', staffIds: [therapist], status: 'active', createdAt: 1, updatedAt: 1,
    });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const robe = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 900_00, maxPrice: 900_00, variantCount: 2, sort: 0, revision: 0 });
    const size = async (label: string) => {
      const variantId = await ctx.db.insert('productVariants', { productId: robe, optionValueIds: [], label, price: 900_00, status: 'active', revision: 0, productStatus: 'active', productName: 'Robe' });
      await ctx.db.insert('stockLevels', { productId: robe, branchId: main, variantId, onHand: 50, revision: 0 });
      return variantId;
    };
    return { thai: await service('thai', 'Thai massage', 1_200_00), oil: await service('oil', 'Oil massage', 1_800_00), therapist, robe, small: await size('Small'), large: await size('Large') };
  });
  let keys = 0;

  const grant = async (id: Id<'sessionGrants'>) => (await s.t.run(ctx => ctx.db.get(id)))!;
  const uses = (id: Id<'sessionGrants'>) => s.t.run(ctx => ctx.db.query('sessionUses').withIndex('by_grantId_and_createdAt', q => q.eq('grantId', id)).collect());
  /** A package for sale: five Thai massages for ฿5,400 (฿6,000 alone), 180 days, unless said otherwise. */
  const make = (product: Partial<Product> = {}) => s.owner.mutation(savePackage, {
    name: 'Thai 5', price: 5_400_00, days: 180, allowTransfer: true, onSale: true, contents: [{ kind: 'session', units: 5, serviceIds: [thai], durationMins: [60] }], ...product,
  });
  const add = async (packageId: Id<'packages'>, sale: Partial<FunctionArgs<typeof addToOrder>> = {}, who: Staff = s.owner) => {
    const versionId = (await s.t.run(ctx => ctx.db.get(packageId)))!.currentVersionId!;
    return await who.mutation(addToOrder, { packageId, versionId, choices: [], ...sale });
  };
  /** Sells a package and pays for it: its sessions (one for each part), its vouchers and the bill. */
  const sellPackage = async (customerId: Id<'customers'>, product: Partial<Product> = {}, sale: Partial<FunctionArgs<typeof addToOrder>> = {}) => {
    const { packageId } = await make(product);
    const { orderId, lineId } = await add(packageId, { customerId, ...sale });
    await s.pay(orderId);
    const contents = (await s.t.run(ctx => ctx.db.get(lineId)))!.saleSnapshot!.contents;
    const grants = contents.flatMap(part => part.grantId ? [part.grantId] : []);
    return { packageId, orderId, lineId, contents, grantId: grants[0], grants, voucherId: contents.find(part => part.voucherId)?.voucherId };
  };
  /** A booked visit for tomorrow at noon, for this guest or nobody named. */
  const visit = (attendeeId?: Id<'customers'>, serviceId: Id<'services'> = thai, minutes = 60) => s.t.run(async ctx => {
    const service = (await ctx.db.get(serviceId))!, start = Date.now() + 24 * HOUR, end = start + minutes * 60_000;
    return await insertFixture(ctx, 'appointments', {
      attendeeId, serviceId, staffId: therapist, guestName: 'Guest', guestPhone: '', guestPhoneDigits: '', status: 'booked', paymentStatus: 'unpaid',
      serviceNameSnapshot: service.name, staffNameSnapshot: 'Mali', start, end, blockedUntil: end, source: 'admin', price: minutes === 60 ? service.price : service.price + 600_00,
      currency: 'THB', confirmationCode: `VISIT-${++keys}`, accessToken: `visit-${keys}`, createdAt: 1, amountPaid: 0, amountRefunded: 0,
    });
  });
  /** The visit on a bill of its own (or on `orderId`): the bill and the visit's row. */
  const visitBill = async (appointmentId: Id<'appointments'>, orderId?: Id<'orders'>, who: Staff = s.owner) => {
    const bill = await who.mutation(api.pos.commands.attach.attach, { appointmentId, ...(orderId ? { orderId } : {}) });
    const line = (await s.view(bill.orderId)).lines.find(row => row.appointmentId === appointmentId)!;
    return { orderId: bill.orderId, lineId: line._id, appointmentId };
  };
  const cover = (lineId: Id<'orderLines'>, grantId: Id<'sessionGrants'>, more: Partial<FunctionArgs<typeof useSession>> = {}, who: Staff = s.owner) =>
    who.mutation(useSession, { lineId, grantId, ...more });
  /** Books a visit, pays it with one session and closes the bill. */
  const useOne = async (grantId: Id<'sessionGrants'>, customerId: Id<'customers'>, serviceId?: Id<'services'>) => {
    const row = await visitBill(await visit(customerId, serviceId));
    await cover(row.lineId, grantId);
    await s.pay(row.orderId);
    return row;
  };
  const edit = async (grantId: Id<'sessionGrants'>, change: Edit, who: Staff = s.owner) => who.mutation(adjust, {
    target: { targetType: 'grant', targetId: grantId }, ...change, expectedRevision: (await grant(grantId)).revision,
    clientKey: `package-edit-${++keys}`, reasonCode: 'guestRequest',
  });
  const selection = async (orderId: Id<'orders'>, parts: ReturnPart[], consent?: string) => {
    const { order } = await s.view(orderId);
    return {
      orderId, parts, clientKey: `package-return-${++keys}`, reason: 'Guest return', tillId: s.tillId, ...(consent ? { consent } : {}),
      expectedRevision: order.revision, expectedCorrectionRevision: order.correctionRevision ?? 0,
    };
  };
  /** Gives parts of a bill back, all money paid out: what went back in satang. */
  const giveBack = async (orderId: Id<'orders'>, parts: ReturnPart[], consent?: string, who: Staff = s.owner) => {
    let state = await who.mutation(api.pos.commands.returnItems.authorize, await selection(orderId, parts, consent));
    let paid = 0;
    for (const [index, { key, amount }] of state.claims.entries()) {
      const at = () => ({ returnId: state.returnId, tillId: s.tillId, operatorRevision: state.operatorRevision, destinationKey: key });
      if (state.claims[index].state === 'owed') state = await who.mutation(api.pos.commands.returnItems.arm, at()) as typeof state;
      state = await who.mutation(api.pos.commands.returnItems.recordPayout, { ...at(), outcome: 'given' }) as typeof state;
      paid += amount;
    }
    return paid;
  };
  const settings = (patch: Partial<{ packageVatTiming: 'atSale' | 'atUse'; packageSplit: 'voucherFaceValue' | 'normalPrice'; preserveExpiredPackageValue: boolean; allowSessionTransfer: boolean; saleSwitches: Partial<Doc<'commerceSettings'>['saleSwitches']> }>) => s.t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(row._id, { ...patch, saleSwitches: { ...row.saleSwitches, ...patch.saleSwitches }, revision: row.revision + 1 });
  });
  return {
    ...s, services: { thai, oil }, therapist, robe: { productId: robe, small, large }, grant, uses, make, add, sellPackage, visit, visitBill, use: cover, useOne, edit, selection, giveBack, settings,
    visitRow: async (id: Id<'appointments'>) => (await s.t.run(ctx => ctx.db.get(id)))!,
    offered: async (orderId: Id<'orders'>, who: Staff = s.owner) => (await who.query(sessionsFor, { orderId }))!,
    packageSheet: (grantId: Id<'sessionGrants'>, who: Staff = s.owner) => who.query(detail, { grantId }),
  };
}
