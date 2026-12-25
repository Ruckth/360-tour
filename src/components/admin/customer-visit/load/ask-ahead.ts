import type { ConvexReactClient } from "convex/react";
import type { FunctionArgs, FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortTodayIso } from "convex/shared/time";
import { parseVisitKey } from "convex/shared/visitKey";

type Client = Pick<ConvexReactClient, "prewarmQuery">;
/** What is known of the visit before it is there: `activityKey` only from a row of today's list. */
type Known = { customerId: Id<"customers"> | null; visit?: string; activityKey?: string };

/** Asks now, and keeps the answer for the page that is about to ask the same (five seconds). */
const asker = (client: Client) => <Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query>) => client.prewarmQuery({ query, args });

/** The visit alone: what every tab of the page asks first. */
export function askVisit(client: Client, { customerId, visit }: Known) {
  asker(client)(api.visits.visit.open, { ...(customerId ? { customerId } : {}), ...(visit ? { visit } : {}), seenOn: resortTodayIso() });
}

/**
 * What the Visit tab asks first, all at once: by itself it asks for its cards only after it knows the visit. Only
 * what this person may ask, and never what goes on record as opened (photos, health results). Each must have the
 * arguments of the part that asks it, or it is asked twice (tests/browser/customer-visit-ahead.spec.ts).
 */
export function askAhead(client: Client, permissions: readonly CustomerPermission[], known: Known) {
  const { customerId, visit, activityKey } = known;
  const kind = parseVisitKey(visit)?.kind;
  const may = (...any: CustomerPermission[]) => any.some((permission) => permissions.includes(permission));
  const ask = asker(client);
  askVisit(client, known);
  if (visit && kind === "stay") ask(api.visits.stay.details, { visit });
  else if (visit && may("care", "treat", "note")) ask(api.visits.care.current, { visit });
  if (!customerId) return;
  if (may("care")) ask(api.visits.warnings.list, { customerId, today: true });
  if (may("healthSee", "healthAdd")) ask(api.visits.health.status, { customerId });
  if (visit && activityKey && kind === "appointment" && may("care", "treat")) ask(api.visits.care.history, { customerId, activityKey, before: visit, limit: 20 });
  if (may("forms", "healthAdd", "care", "treat")) {
    ask(api.visits.visit.pastForms, { customerId });
    ask(api.visits.visit.pastBookings, { customerId });
  }
}
