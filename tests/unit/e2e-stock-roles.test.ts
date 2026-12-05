// The e2e specs share one owner and run in parallel, so granting stock roles must survive another
// spec writing the same grant between this spec's read and its write.
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { ALL_STOCK_ROLES, grantAllStockRoles } from "../e2e/stock-roles";

const NONE = { requester: false, approver: false, buyer: false, receiver: false, lead: false };
type Grant = { roles: typeof NONE; revision: number };
const branchId = "k17branch" as Id<"branches">;
const email = "owner@example.com";

/** One stock grant behind setGrant's revision check. After each read, another spec writes the next of `meanwhile`. */
function backend(grant: Grant | null, meanwhile: Grant[] = []) {
  const fake = {
    grant,
    writes: [] as number[],
    query: async () => {
      const page = [{ email, staffGrantId: "k17grant", stockGrant: fake.grant && { ...fake.grant } }];
      fake.grant = meanwhile.shift() ?? fake.grant;
      return { page };
    },
    mutation: async (_: unknown, { expectedRevision, roles }: { expectedRevision: number; roles: typeof NONE }) => {
      fake.writes.push(expectedRevision);
      if (expectedRevision !== (fake.grant?.revision ?? 0))
        throw new ConvexError({ code: "STALE_STOCK_GRANT", message: "This access grant changed. Reload and try again." });
      fake.grant = { roles, revision: expectedRevision + 1 };
    },
  };
  return fake;
}
const grant = (fake: ReturnType<typeof backend>, attempts?: number) =>
  grantAllStockRoles(fake as unknown as Parameters<typeof grantAllStockRoles>[0], branchId, email, attempts);

describe("grantAllStockRoles", () => {
  it("is done when another spec gave the same roles between its read and its write", async () => {
    const fake = backend(null, [{ roles: { ...ALL_STOCK_ROLES }, revision: 1 }]);
    await grant(fake);
    // Its one write was stale; reading again finds the roles, so it stops there.
    expect(fake.writes).toEqual([0]);
    expect(fake.grant).toEqual({ roles: ALL_STOCK_ROLES, revision: 1 });
  });

  it("reads the new revision and writes again when another spec changed the grant to something else", async () => {
    const fake = backend({ roles: NONE, revision: 1 }, [{ roles: { ...NONE, receiver: true }, revision: 2 }]);
    await grant(fake);
    expect(fake.writes).toEqual([1, 2]);
    expect(fake.grant).toEqual({ roles: ALL_STOCK_ROLES, revision: 3 });
  });

  it("writes nothing when the roles are already there", async () => {
    const fake = backend({ roles: { ...ALL_STOCK_ROLES }, revision: 4 });
    await grant(fake);
    expect(fake.writes).toEqual([]);
  });

  it("gives up after its attempts, with the stale error", async () => {
    const fake = backend({ roles: NONE, revision: 1 }, [{ roles: NONE, revision: 2 }, { roles: NONE, revision: 3 }]);
    await expect(grant(fake, 2)).rejects.toMatchObject({ data: { code: "STALE_STOCK_GRANT" } });
    expect(fake.writes).toEqual([1, 2]);
  });
});
