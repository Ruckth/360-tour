import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

/** Every stock role. Specs that need stock give the shared integration owner all of them and leave them. */
export const ALL_STOCK_ROLES = { requester: true, approver: true, buyer: true, receiver: true, lead: true } as const;
const roleNames = Object.keys(ALL_STOCK_ROLES) as (keyof typeof ALL_STOCK_ROLES)[];

const isStale = (error: unknown) => (error as { data?: { code?: unknown } } | null)?.data?.code === "STALE_STOCK_GRANT";

/**
 * Gives `email` every stock role in the branch. Specs run in parallel as the same owner, so this is
 * idempotent: roles already given count as done, and a stale revision (another spec wrote the grant
 * between this read and this write) is read again and retried.
 */
export async function grantAllStockRoles(
  backend: Pick<ConvexHttpClient, "query" | "mutation">,
  branchId: Id<"branches">,
  email: string,
  attempts = 3,
) {
  const stock = api.commerce.stock;
  for (let attempt = 1; ; attempt++) {
    const grant = (await backend.query(stock.listGrants, { branchId, email, paginationOpts: { cursor: null, numItems: 25 } }))
      .page.find((row) => row.email === email);
    if (!grant) throw new Error(`${email} must have a staff grant in this branch.`);
    if (roleNames.every((role) => grant.stockGrant?.roles[role])) return;
    try {
      await backend.mutation(stock.setGrant, {
        branchId, staffGrantId: grant.staffGrantId, expectedRevision: grant.stockGrant?.revision ?? 0, roles: ALL_STOCK_ROLES,
      });
      return;
    } catch (error) {
      if (attempt >= attempts || !isStale(error)) throw error;
    }
  }
}
