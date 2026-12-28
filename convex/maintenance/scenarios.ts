// invariant-only: plain Errors here are operator tooling and configuration invariants. User-facing refusals use shared/refuse.
import type { MutationCtx } from '../_generated/server';
import type { Doc, Id, TableNames } from '../_generated/dataModel';
import schema from '../schema';
import { seedProperties } from './seeds/properties';
import { seedRooms } from './seeds/rooms';
import { seedStaffServicesData } from './seeds/staffServices';
import { createBookingRecord, recordStayPayment, blockBookingDates, writeBooking } from '../bookings/model';



import { insertOrder } from '../pos/model';
import { initialInboxProjection, inboxProjection } from '../messaging/model';
import { resolveCommerceSettings } from '../commerce/model';
import { cleanBranchProfile, insertBranch, PRIMARY_BRANCH } from '../branches/model';
import { DEFAULT_CASHIER_RULES, STAFF_INVITATION_TTL_MS } from '../shared/staffTypes';
import { createGuestToken, hashGuestToken } from '../auth/model';
import { splitPackagePrice, type PackageContent } from '../shared/commerce';
import { PROFIT_RULES, REPORT_RULES } from '../shared/reportSources';

export type ScenarioName = 'empty' | 'new-resort' | 'demo-resort' | 'busy-weekend' | 'two-branch';
const tables = Object.keys(schema.tables) as TableNames[];
export async function scenarioCounts(ctx: MutationCtx) {
  const counts = {} as Record<TableNames, number>;
  for (const table of tables) {
    let count = 0;
    for await (const _row of ctx.db.query(table)) { void _row; count++; }
    counts[table] = count;
  }
  return counts;
}
async function seedSecondBranch(ctx: MutationCtx, samui: Id<'branches'>, now: number, demoAccess: boolean) {
  const phuket = await insertBranch(ctx, {
    key: 'phuket', slug: 'phuket', name: 'Phuket', state: 'setup',
    issuer: { ...PRIMARY_BRANCH.issuer, branchCode: '00001', address: '21 Moo 5, Kamala, Kathu, Phuket 83150' },
  }, 'system:seed');
  if (!demoAccess) return;
  const invites = [
    { email: 'niran@example.com', role: 'manager', branchIds: [samui, phuket] },
    { email: 'ploy@example.com', role: 'cashier', branchIds: [samui] },
    { email: 'kanya@example.com', role: 'manager', branchIds: [phuket] },
  ] as const;
  for (const { branchIds, ...invite } of invites) {
    await ctx.db.insert('staffGrants', {
      ...invite, branchIds: [...branchIds], revision: 1, inviteExpiresAt: now + STAFF_INVITATION_TTL_MS,
      createdAt: now, updatedAt: now, updatedByEmail: 'system:seed',
    });
  }
}

/** Gift vouchers to try by hand. Selling them stays off until the owner turns it on; a new resort starts with none. */
async function seedVoucherProducts(ctx: MutationCtx) {
  for (const [name, faceValue] of [['Small gift', 1_000_00], ['Spa gift', 2_000_00], ['Weekend gift', 5_000_00]] as const) {
    await ctx.db.insert('voucherTemplates', { name, faceValue, validityDays: 365, status: 'active', sort: faceValue, revision: 1 });
  }
}

/** Packages to try by hand: one kind of session, a choice of two, and one with a gift voucher inside. Selling them is off too. */
async function seedPackages(ctx: MutationCtx) {
  const [thai, aroma] = await Promise.all(['thai-massage', 'aromatherapy'].map(async slug =>
    (await ctx.db.query('services').withIndex('by_slug', q => q.eq('slug', slug)).unique())!));
  const thaiHour = { name: '5 Thai massages', price: 10_800_00, services: [thai], units: 5, minutes: 60, each: 2_400_00, voucher: 0 };
  const packages = [
    { ...thaiHour, name: 'Spa day', price: 5_500_00, units: 2, voucher: 1_000_00 },
    thaiHour,
    { name: '10 long massages', price: 27_000_00, services: [thai, aroma], units: 10, minutes: 90, each: 3_200_00, voucher: 0 },
  ];
  for (const { name, price, services, units, minutes, each, voucher } of packages) {
    const contents: Doc<'packageVersions'>['contents'] = [{
      kind: 'session', contentKey: 'part-1', label: services.map(service => service.name).join(' / '), units, serviceIds: services.map(service => service._id), durationMins: [minutes],
    }];
    const values: PackageContent[] = [{ kind: 'sessions', contentKey: 'part-1', units, serviceUnitPrices: services.map(() => each) }];
    if (voucher) {
      contents.push({ kind: 'voucher', contentKey: 'part-2', faceValue: voucher });
      values.push({ kind: 'voucher', contentKey: 'part-2', face: voucher });
    }
    const { shares } = splitPackagePrice({ price, contents: values }, { packageSplit: 'voucher_face_value' });
    const packageId = await ctx.db.insert('packages', { name, status: 'active', sort: price, revision: 1 });
    const currentVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name, price, validityDays: 180, allowTransfer: true, contents,
      estimatedSplit: shares.map(share => ({ contentKey: share.contentKey, amount: share.paidShare })),
    });
    await ctx.db.patch(packageId, { currentVersionId });
  }
}

/**
 * W1a demo rows for /admin/transfers: a transfer the check window closed, and the late money it left to
 * resolve. Both are closed or recorded, so nothing holds the stay. (The seed till runs payment attempts,
 * which cannot confirm transfers, so there is no till-receipt example.)
 */
async function seedTransferExample(ctx: MutationCtx, branchId: Id<'branches'>, bookingId: Id<'bookings'>,
  account: { bankName: string; accountName: string; accountNumber: string; version: number }, now: number) {
  const booking = (await ctx.db.get(bookingId))!;
  const hour = 3_600_000;
  const opened = now - 30 * hour;
  const amountMinor = booking.total - booking.amountPaid;
  const accountKey = account.accountNumber.replace(/\D/g, '');
  const checkId = await ctx.db.insert('guestTransferChecks', {
    bookingId, branchId, attemptKey: 'seed-transfer-1', reference: booking.confirmationCode ?? 'DEMO-TRANSFER', amountMinor, currency: booking.currency,
    bookingRevision: booking.revision ?? 0, account, accountKey, subjectHash: 'seed:scenario-guest-2', state: 'closed', createdAt: opened,
    submittedAt: opened + hour, deadlineAt: opened + 25 * hour, dueAt: opened + 25 * hour,
    closedAt: opened + 25 * hour, closedBy: 'system:transfer-clock', closeReason: 'deadline',
  });
  await ctx.db.insert('guestTransferCredits', {
    branchId, accountKey, creditKey: 'DEMO0001', reference: 'DEMO 0001', amountMinor, receivedAt: now - 2 * hour, checkId, bookingId,
    note: 'Arrived after the check window (demo data)', recordedAt: now - hour, recordedBy: 'system:seed', status: 'open',
  });
}

/** Atomic, bounded sample data. Refuses any nonempty database; it never clears or partially repairs one. */
export async function seedScenario(ctx: MutationCtx, name: ScenarioName, demoAccess = false,
  primaryBranch?: Pick<Doc<'branches'>, 'name' | 'slug' | 'issuer'>) {
  for (const table of tables) if (await ctx.db.query(table).first()) throw new Error(`Seed requires an empty database; ${table} is not empty`);
  if ((name === 'new-resort') !== Boolean(primaryBranch)) throw new Error('Supply the primary branch profile for the new-resort scenario only.');
  if (name === 'empty') return { scenario: name, counts: await scenarioCounts(ctx), bookings: [], conversation: null };
  const now = Date.now();
  const branch = primaryBranch ? { ...PRIMARY_BRANCH, ...cleanBranchProfile(primaryBranch) } : PRIMARY_BRANCH;
  const samui = await insertBranch(ctx, branch, 'system:seed');
  await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), revision: 1 });
  // No earlier orders to mark here, so Returned reads its own index from the first sale.
  await ctx.db.insert('listBackfills', { name: 'returnedOrders' });
  // Nor to fill: every sale from here on makes its own report rows.
  await ctx.db.insert('reportState', { rules: REPORT_RULES, profitRules: PROFIT_RULES, filledAt: now });
  if (name === 'new-resort') return { scenario: name, counts: await scenarioCounts(ctx), bookings: [], conversation: null };
  if (name === 'two-branch') await seedSecondBranch(ctx, samui, now, demoAccess);
  const properties = await seedProperties(ctx);
  await seedRooms(ctx, properties);
  await seedStaffServicesData(ctx);
  await seedVoucherProducts(ctx);
  await seedPackages(ctx);
  const { revision, ...rules } = DEFAULT_CASHIER_RULES;
  await ctx.db.insert('cashierRules', { key: 'default', ...rules, revision, updatedAt: now, updatedByEmail: 'system:seed' });
  // W1a: the demo resort has a placeholder transfer account saved but switched off; other scenarios have none.
  // Never real bank details, and no PromptPay ID, so a seeded QR can never pay a real account.
  const guestPaymentConfig = name === 'demo-resort' ? {
    revision: 1, stayGuestTransfer: false, rememberGuestDetails: false, transferCheckHours: 24, updatedAt: now, updatedByEmail: 'system:seed',
    transferAccount: { bankName: 'Demo Bank (not real)', accountName: 'Auralis Cove Retreat demo', accountNumber: '000-0-00000-0', version: 1 },
  } : undefined;
  await ctx.db.insert('siteSettings', { key: 'default', revision: 0, businessName: 'Auralis Cove Retreat', updatedAt: now, updatedByEmail: 'system:seed', ...(guestPaymentConfig ? { guestPaymentConfig } : {}) });
  await ctx.db.insert('businessFacts', { title: 'Demo resort', body: 'This is a preview resort. Ask staff to verify special requests.', searchText: 'demo preview resort staff special requests', source: 'Seed scenario', status: 'approved', revision: 1, createdAt: now, updatedAt: now, createdByAdminEmail: 'system:seed', updatedByAdminEmail: 'system:seed' });
  const bookings: Array<{ bookingId: Id<'bookings'>; accessToken: string }> = [];
  const slugs = ['pool-villa', 'garden-suite', 'penthouse'];
  for (let i = 0; i < (name === 'busy-weekend' ? 6 : 2); i++) {
    const inAt = now + (7 + Math.floor(i / 3) * 7) * 86400000;
    const stay = await createBookingRecord(ctx, { propertySlug: slugs[i % 3], checkIn: new Date(inAt).toISOString().slice(0, 10), checkOut: new Date(inAt + 2 * 86400000).toISOString().slice(0, 10), guests: 2, guestName: `Scenario guest ${i + 1}`, guestPhone: `+6681000200${i}`, guestEmail: `guest${i + 1}@example.test`, source: 'admin', actor: 'system:seed', guestEmailsOff: true });
    if (i === 0) await recordStayPayment(ctx, stay.bookingId, { origin: 'manual', method: 'cash', actor: 'system:seed', paymentLabel: 'admin', notifyGuest: false, idempotencyKey: `seed-payment-${i}` });
    else {
      const booking = (await ctx.db.get(stay.bookingId))!;
      await blockBookingDates(ctx, booking, stay.bookingId);
      await writeBooking(ctx, booking, { status: 'confirmed' }, { actor: 'system:seed', kind: 'confirmed' });
    }
    bookings.push(stay);
  }
  if (guestPaymentConfig) await seedTransferExample(ctx, samui, bookings[1].bookingId, guestPaymentConfig.transferAccount, now);
  const order = await insertOrder(ctx, 'system:seed');
  await ctx.db.insert('orderLines', { orderId: order._id, kind: 'extra', name: 'Welcome refreshments', unitPrice: 15000, catalogUnitPrice: 15000, currency: 'THB', qty: 1, createdAt: now });
  await ctx.db.patch(order._id, { total: 15000, due: 15000, itemCount: 1, hasItems: true });
  const guestToken = createGuestToken();
  const sessionId = await ctx.db.insert('conversations', { ...initialInboxProjection(now), channel: 'web', visitorId: 'scenario:inbox', visitorName: 'Scenario guest', guestTokenHash: await hashGuestToken(guestToken), currentPath: '/chat', lastSeenAt: now, lastOpenedAt: now, messageCount: 1, latestMessageAt: now, adminSortAt: now, adminSearchText: 'scenario guest airport arrival', aiPaused: true, adminStatus: 'open', inboxState: 'needs_staff', inboxReason: 'handoff', inboxHandoff: true, createdAt: now });
  const messageId = await ctx.db.insert('messages', { sessionId, role: 'user', content: 'Could staff help arrange our airport arrival?', timestamp: now });
  await ctx.db.patch(sessionId, { ...await inboxProjection(ctx, (await ctx.db.get(sessionId))!), latestGuestMessageId: messageId });
  return { scenario: name, counts: await scenarioCounts(ctx), bookings, openOrderId: order._id, conversation: { sessionId, guestToken } };
}
