import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { emptyStockRoles, type StockRoles } from '../commerce/private/stockAccess';
import { stockSearchFields } from '../commerce/private/stockCatalog';
import { writeStockMovement } from '../commerce/private/stockLedger';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from './staff.test-support';

const count = api.commerce.stockCount;
const DAY = 86_400_000;

/** Scheduled pages and lot-expiry timers run only when a test drains them; the clock itself stays real. */
export function fakeCountTimers() {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });
}

export const refusal = (code: string) => ({ data: expect.objectContaining({ code }) as unknown });

export type CountItem = {
  name: string; sku?: string; barcode?: string; onHand?: number; tracked?: { code: string; quantity: number }[];
  status?: 'active' | 'archived'; needsRecount?: boolean; categoryId?: Id<'productCategories'>;
};

/** One product with one variant: lots with a 90-day expiry when tracked, otherwise `onHand` (which may be below 0). */
export async function seedCountItem(ctx: MutationCtx, branchId: Id<'branches'>, categoryId: Id<'productCategories'>, item: CountItem) {
  const status = item.status ?? 'active';
  const productId = await ctx.db.insert('products', {
    categoryId: item.categoryId ?? categoryId, name: item.name, status, vatProfile: 'standard', options: [],
    minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 1,
  });
  const variantId = await ctx.db.insert('productVariants', {
    productId, optionValueIds: [], label: 'Standard', sku: item.sku, barcode: item.barcode, price: 1000, status, revision: 1,
    ...stockSearchFields({ name: item.name, status }, { label: 'Standard', sku: item.sku, barcode: item.barcode }),
  });
  if (item.tracked) {
    await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: 1 });
    for (const lot of item.tracked) {
      await writeStockMovement(ctx, {
        branchId, variantId, delta: lot.quantity, kind: 'opening', sourceKey: `seed:${variantId}:${lot.code}`, actor: 'seed',
        lotReceipt: { code: lot.code, expiresAt: Date.now() + 90 * DAY },
      });
    }
  } else if (item.onHand !== undefined) {
    await writeStockMovement(ctx, { branchId, variantId, delta: item.onHand, kind: 'opening', sourceKey: `seed:${variantId}`, actor: 'seed', allowNegative: true });
  }
  if (item.needsRecount) {
    const level = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique();
    if (level) await ctx.db.patch(level._id, { needsRecount: true });
    else await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 0, revision: 1, needsRecount: true });
  }
  return variantId;
}

/** Staff with stock roles at `grantAt` (default: every branch they work at). No `tokenIdentifier`: invited, not signed in yet. */
export async function addCountStaff(ctx: MutationCtx, staff: {
  email: string; tokenIdentifier?: string; role: 'manager' | 'cashier'; branchIds: Id<'branches'>[]; roles: Partial<StockRoles>; grantAt?: Id<'branches'>[];
}) {
  const staffGrantId = await ctx.db.insert('staffGrants', {
    role: staff.role, branchIds: staff.branchIds, email: staff.email, tokenIdentifier: staff.tokenIdentifier,
    createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
  });
  for (const branchId of staff.grantAt ?? staff.branchIds) {
    await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { ...emptyStockRoles, ...staff.roles }, revision: 1, changedBy: 'owner', changedAt: 1 });
  }
  return staffGrantId;
}

export type CountRow = { _id: Id<'stockCountLines'>; revision: number; label: string; lotCode?: string; variantId: Id<'productVariants'>; status: string } & Record<string, unknown>;

/** Reads every page of a paged query, 25 at a time. */
export async function allPages<T>(read: (paginationOpts: { numItems: number; cursor: string | null }) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>) {
  const rows: T[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: T[]; isDone: boolean; continueCursor: string } = await read({ numItems: 25, cursor });
    rows.push(...result.page);
    if (result.isDone) return rows;
    cursor = result.continueCursor;
  }
}

/**
 * The owner, two branches (the main one and `beach-shop`), Ploy (lead), Nok and Aom (counters), and the round helpers.
 * Each suite adds its own staff grants and items.
 */
export async function countBase() {
  const t = convexTest(schema, import.meta.glob('/convex/**/*.ts'));
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const as = (email: string, tokenIdentifier: string) => t.withIdentity({ email, emailVerified: true, tokenIdentifier });
  const lead = as('ploy@example.com', 'lead');
  const receiver = as('nok@example.com', 'receiver');
  const second = as('aom@example.com', 'second');
  const { branchId, otherBranchId } = await t.run(async ctx => ({ branchId: await seedTestBranch(ctx), otherBranchId: await seedTestBranch(ctx, 'beach-shop') }));
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const start = async (args: Partial<FunctionArgs<typeof count.startCount>> = {}, by = lead) => {
    const sessionId = await by.mutation(count.startCount, {
      branchId, operationKey: `start-${Math.random().toString(36).slice(2)}`, scope: { kind: 'branch' }, ...args,
    });
    await drain();
    return sessionId;
  };
  const lines = (sessionId: Id<'stockCountSessions'>, by = lead, status?: 'pending' | 'counted' | 'recount') =>
    allPages(paginationOpts => by.query(count.countLines, { branchId, sessionId, status, paginationOpts }) as Promise<{ page: CountRow[]; isDone: boolean; continueCursor: string }>);
  const level = (variantId: Id<'productVariants'>, at = branchId) => t.run(ctx => ctx.db.query('stockLevels')
    .withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', at)).unique());
  return { t, owner, as, lead, receiver, second, branchId, otherBranchId, drain, start, lines, level };
}
