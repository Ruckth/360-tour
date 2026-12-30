import { v, type Infer } from 'convex/values';

/**
 * How a massage will be paid, as said when it was booked. Only a plan, for the people at the till: it takes no
 * money, puts nothing on a bill and uses no session. What was paid is on the appointment itself.
 */
export const payPlanValidator = v.union(v.literal('at_spa'), v.literal('villa_bill'), v.literal('package'));

export type PayPlan = Infer<typeof payPlanValidator>;

export const PAY_PLAN_TITLE = 'How it’s paid';

/** Staff screens say these. */
export const PAY_PLANS: Record<PayPlan, string> = { at_spa: 'Pays at the spa', villa_bill: 'On the villa bill', package: 'Uses 1 session' };

/** A villa bill needs the villa stay it goes on. */
export const payPlanProblem = (plan: PayPlan | undefined, appointment: { bookingId?: string }) =>
	plan === 'villa_bill' && !appointment.bookingId ? 'Link the guest’s villa stay first, or choose another way to pay.' : null;

/** Said, and not yet replaced by a payment or a session. */
export const payPlanToShow = (appointment: { payPlan?: PayPlan; paymentStatus: string; coverage?: unknown }) =>
	appointment.payPlan && appointment.paymentStatus === 'unpaid' && !appointment.coverage ? PAY_PLANS[appointment.payPlan] : null;
