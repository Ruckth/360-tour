import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { findDevicePaymentTill, validPaymentDeviceKey } from '../../pos/model';

/** The till a checkout page takes payment on: its row, and the key of the browser it belongs to. */
export const paymentTillLoad = v.object({ tillId: v.id('tills'), deviceKey: v.optional(v.string()) });

export function refuseReload(): never {
  throw new ConvexError({ code: 'TILL_NEEDS_RELOAD', message: 'Reload this till before taking payment.' });
}

/** Whether this device may take payment on `till`: it is the device's own, and nobody retired it. */
export function tillAdmitted(till: Doc<'tills'> | undefined, tillId: string | undefined): till is Doc<'tills'> {
  return till !== undefined && till.key === 'payment' && till._id === tillId;
}

/** A payment starts, is instructed or is taken over only on this device's own till (commerce/tills acknowledge). */
export async function assertAttemptPaymentAdmission(ctx: QueryCtx, load: Infer<typeof paymentTillLoad> | undefined) {
  if (!load || !validPaymentDeviceKey(load.deviceKey)) refuseReload();
  const till = await findDevicePaymentTill(ctx, load.deviceKey);
  if (!tillAdmitted(till, load.tillId)) refuseReload();
  return till;
}
