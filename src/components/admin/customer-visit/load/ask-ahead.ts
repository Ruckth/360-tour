import type { ConvexReactClient } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType, OptionalRestArgs } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortTodayIso } from "convex/shared/time";
import { HEALTH_CARD_FORMS } from "convex/shared/visitAnswers";
import { parseVisitKey } from "convex/shared/visitKey";
import type { VisitData } from "../types";

export type Client = Pick<ConvexReactClient, "prewarmQuery" | "watchQuery">;
/** What is known of the visit before it is there: `activityKey` only from a row of today's list. */
export type Known = { customerId: Id<"customers"> | null; visit?: string; activityKey?: string };
type Ask = <Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query>) => void;

/** Asks now, and keeps the answer for the page that is about to ask the same (five seconds). */
export const asker = (client: Pick<Client, "prewarmQuery">): Ask => (query, args) => { client.prewarmQuery({ query, args }); };
const mayOf = (permissions: readonly CustomerPermission[]) => (...any: CustomerPermission[]) => any.some((permission) => permissions.includes(permission));
export const visitArgs = ({ customerId, visit }: Known) => ({ ...(customerId ? { customerId } : {}), ...(visit ? { visit } : {}), seenOn: resortTodayIso() });

/*
 * What is asked before the part of the page that shows it does. Only what this person may ask, and never what goes
 * on record as opened (photos, health results). Each must have the arguments of the part that asks it, or it is
 * asked twice (tests/browser/customer-visit-ahead.spec.ts).
 */

/** What the Visit tab asks beside the visit itself: by itself it asks for its cards only after it knows the visit. */
function besideVisit(ask: Ask, permissions: readonly CustomerPermission[], { customerId, visit, activityKey }: Known) {
  const kind = parseVisitKey(visit)?.kind;
  const may = mayOf(permissions);
  if (visit && kind === "stay") ask(api.visits.stay.details, { visit });
  else if (visit && may("care", "treat", "note")) ask(api.visits.care.current, { visit });
  if (!customerId) return;
  if (may("care")) ask(api.visits.warnings.list, { customerId, today: true, seenOn: resortTodayIso() });
  if (may("healthSee", "healthAdd")) ask(api.visits.health.status, { customerId });
  if (visit && activityKey && kind === "appointment" && may("care", "treat")) ask(api.visits.care.history, { customerId, activityKey, before: visit, limit: 20 });
  if (may("forms", "healthAdd", "care", "treat")) {
    ask(api.visits.visit.pastForms, { customerId });
    ask(api.visits.visit.pastBookings, { customerId });
  }
}

/** What its open step and its cards ask once the visit is there. */
function afterVisit(ask: Ask, permissions: readonly CustomerPermission[], visit: VisitData) {
  const { customerId, key } = visit;
  const may = mayOf(permissions), card = (id: VisitData["cards"][number]["id"]) => visit.cards.some((item) => item.id === id);
  const open = visit.steps.find((item) => item.id === visit.currentStepId), step = open?.kind;
  // The questions asked on the step itself, and the form that is a step. The health cards' own forms ask for none.
  const form = step === "form" && open?.mine && open.formKey && !HEALTH_CARD_FORMS.includes(open.formKey) ? open.formKey : null;
  if (customerId) for (const formKey of new Set([visit.ask, form])) if (formKey) ask(api.visits.answers.prepare, { visit: key, formKey });
  if (card("plan") && customerId && may("healthSee", "healthAdd")) ask(api.visits.health.standing, { customerId });
  if (may("treat") && customerId && (step === "body" || step === "run" || card("prefs"))) ask(api.visits.warnings.rules, { customerId, seenOn: resortTodayIso() });
  if (card("pack") && customerId) ask(api.visits.care.packages, { customerId, seenOn: resortTodayIso() });
  if ((card("due") || step === "key") && visit.bookingId && may("money")) ask(api.visits.stay.balance, { visit: key });
  if (step === "register" || step === "key") ask(api.visits.stay.registrationState, { visit: key });
}

/** The visit alone: what every tab of the page asks first. */
export const askVisit = (client: Client, known: Known) => asker(client)(api.visits.visit.open, visitArgs(known));

/** An answer the client has already; undefined for none, or a refusal, which the page says itself. */
export function answered<Query extends FunctionReference<"query">>(client: Client, query: Query, args: FunctionArgs<Query>): FunctionReturnType<Query> | undefined {
  try { return client.watchQuery(query, ...[args] as unknown as OptionalRestArgs<Query>).localQueryResult(); } catch { return undefined; }
}

/** What the Visit tab asks first, all at once; and what comes after it, when the visit is there already (`keepReady`). */
export function askAhead(client: Client, permissions: readonly CustomerPermission[], known: Known) {
  const ask = asker(client);
  askVisit(client, known);
  besideVisit(ask, permissions, known);
  const ready = answered(client, api.visits.visit.open, visitArgs(known))?.visit;
  if (ready) afterVisit(ask, permissions, ready);
}

/** Keeps answers live until `letGo`. A read the server refuses is let go by itself, so the page asks it anew. */
function keeper(client: Client) {
  const held = new Set<() => void>();
  let over = false;
  function hold<Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query>, then?: (answer: FunctionReturnType<Query>) => void) {
    if (over) return;
    const watch = client.watchQuery(query, ...[args] as unknown as OptionalRestArgs<Query>);
    const look = () => {
      try {
        const answer = watch.localQueryResult();
        if (answer !== undefined) then?.(answer);
      } catch { drop(); }
    };
    const stop = watch.onUpdate(look);
    function drop() { held.delete(drop); stop(); }
    held.add(drop);
    look();
  }
  return {
    hold,
    letGo: () => {
      over = true;
      for (const drop of [...held]) drop();
    },
  };
}

/**
 * Keeps the visit alone live, until the function it answers is called: its name and steps are there at once, and the
 * tap asks for all the rest together (`askAhead`).
 */
export function keepVisit(client: Client, known: Known): () => void {
  const { hold, letGo } = keeper(client);
  hold(api.visits.visit.open, visitArgs(known));
  return letGo;
}

/**
 * Keeps one visit live with what its page asks for, until the function it answers is called: opening it then waits
 * for nothing but what goes on record as opened.
 */
export function keepReady(client: Client, permissions: readonly CustomerPermission[], known: Known): () => void {
  const { hold, letGo } = keeper(client);
  let asked = "";
  hold(api.visits.visit.open, visitArgs(known), ({ visit }) => {
    // Once for each step it stands at: the next step asks other things.
    if (!visit || asked === `${visit.customerId}:${visit.currentStepId}`) return;
    asked = `${visit.customerId}:${visit.currentStepId}`;
    afterVisit(hold, permissions, visit);
  });
  besideVisit(hold, permissions, known);
  return letGo;
}
