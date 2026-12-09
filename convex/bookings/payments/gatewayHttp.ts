import { internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { attemptRefOf, providerRefOf, type VerifiedWebhook } from './gateway';

/**
 * W1b-2: the shared HTTP step for gateway webhooks (http.ts calls it after the signature check). An
 * event about a guest's online order payment is saved with its work state before we acknowledge it;
 * the drain (pos/onlinePayments.ts) then looks the payment up again and posts it once. Returns null
 * for events that are not ours (stay and service payments keep their own handlers), else the reply.
 */
export async function routeGatewayEvent(ctx: Pick<ActionCtx, 'runMutation'>, providerId: string, verified: VerifiedWebhook): Promise<Response | null> {
  const attemptKey = attemptRefOf(verified.ref);
  const providerObjectId = providerRefOf(verified.ref);
  if (!verified.eventKey || (!attemptKey && !providerObjectId)) return null;
  try {
    const { handled } = await ctx.runMutation(internal.pos.onlinePayments.receiveProviderEvent, {
      providerId, eventKey: verified.eventKey, ...(attemptKey ? { attemptKey } : {}), ...(providerObjectId ? { providerObjectId } : {}),
    });
    return handled ? new Response('ok') : null;
  } catch (error) {
    console.error('Gateway event could not be saved', error);
    return new Response('Could not record payment event', { status: 500 });
  }
}
