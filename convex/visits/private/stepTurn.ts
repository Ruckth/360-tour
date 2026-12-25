import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { canAccessGuestRegistration, type CustomerActor } from '../../auth/model';
import { stepsFor, type VisitStep } from '../../shared/visitActivities';
import { stayRides } from './stayRide';

/** The steps of a visit this person gets, for the page and for today's list alike: money steps only with `money`, and no airport car step to get past when no ride is booked. `rides`: the stay's, when already read. */
export async function stepsShown(ctx: QueryCtx, actor: CustomerActor, activity: Parameters<typeof stepsFor>[0], service: Parameters<typeof stepsFor>[1], booking: Doc<'bookings'> | null, rides?: readonly Id<'appointments'>[] | null): Promise<VisitStep[]> {
  const noRide = booking !== null && !(rides ?? await stayRides(ctx, booking._id)).length;
  return stepsFor(activity, service).filter(step => (step.kind !== 'pay' || actor.permissions.includes('money')) && !(noRide && step.id === 'car'));
}

/**
 * Whether this person can do a step, for the page and for today's list alike: they have its switch, and for
 * the guest register also the villa. `waiting` names who does it when the switch is there but the villa isn't.
 */
export async function stepTurn(ctx: QueryCtx, actor: CustomerActor, step: Pick<VisitStep, 'kind' | 'need'>, propertyId: Id<'properties'> | undefined): Promise<{ mine: boolean; waiting?: string }> {
  if (!actor.permissions.includes(step.need)) return { mine: false };
  if (step.kind !== 'register' || !propertyId || await canAccessGuestRegistration(ctx, actor, propertyId)) return { mine: true };
  return { mine: false, waiting: 'the owner or villa manager' };
}
