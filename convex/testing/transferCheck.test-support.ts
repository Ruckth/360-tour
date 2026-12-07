import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { seedTestBranch } from './staff.test-support';

/**
 * Holds a stay for a sent guest bank transfer (W1a), as `markTransferSent` leaves it, so guard
 * tests in other suites need no payment settings. Returns the check id.
 */
export async function holdForTransferCheck(ctx: MutationCtx, bookingId: Id<'bookings'>) {
  const booking = (await ctx.db.get(bookingId))!;
  const branchId = (await ctx.db.query('branches').first())?._id ?? await seedTestBranch(ctx);
  const now = Date.now();
  const checkId = await ctx.db.insert('guestTransferChecks', {
    bookingId, branchId, attemptKey: `test-${bookingId}`, reference: 'TEST-REF', amountMinor: Math.max(1, booking.total - booking.amountPaid),
    currency: booking.currency, bookingRevision: booking.revision ?? 0,
    account: { version: 1, bankName: 'Kasikornbank', accountName: 'Resort Co., Ltd.', accountNumber: '123-4-56789-0' },
    accountKey: '1234567890', subjectHash: `test-${bookingId}`, state: 'submitted', createdAt: now,
    dueAt: now + 8 * 3_600_000, submittedAt: now, deadlineAt: now + 8 * 3_600_000,
  });
  await ctx.db.patch(bookingId, { activeTransferCheckId: checkId });
  return checkId;
}
