// @vitest-environment edge-runtime
import type { FunctionReturnType } from "convex/server";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import type { StockRoles } from "./commerce/private/stockAccess";
import { GUIDES, type GuideId } from "./shared/guides";
import type { Guide } from "./shared/guides/types";
import { addCountStaff, countBase } from "./testing/stockCount.test-support";

// A guide says who can do its job. The server decides that, so the two are compared here for every kind of person.
type May = FunctionReturnType<typeof api.commerce.stock.access>;
const PEOPLE = {
  requester: ["manager", ["requester"]], buyer: ["manager", ["buyer"]], approver: ["manager", ["approver"]], receiver: ["manager", ["receiver"]], lead: ["manager", ["lead"]],
  "cashier, lead": ["cashier", ["lead"]], "requester and buyer": ["manager", ["requester", "buyer"]],
} as const satisfies Record<string, readonly ["manager" | "cashier", readonly (keyof StockRoles)[]]>;
type Person = keyof typeof PEOPLE | "owner";
/** What the last button of each guide needs, and who has it. */
const NEEDS: Record<Extract<GuideId, `stock.${string}`>, { may: (access: May) => boolean; who: Person[]; says: string[] }> = {
  "stock.write_off": { may: (a) => a.lead, who: ["lead", "cashier, lead"], says: ["Stock lead"] },
  "stock.count": { may: (a) => a.canCount, who: ["owner", "receiver", "lead", "cashier, lead"], says: ["owner", "Receiver", "Stock lead"] },
  "stock.trace_change": { may: (a) => a.read, who: ["requester", "buyer", "approver", "receiver", "lead", "cashier, lead", "requester and buyer"], says: [] },
  "stock.set_cost": { may: (a) => a.canReadCost, who: ["owner", "buyer", "lead", "cashier, lead", "requester and buyer"], says: ["owner", "Buyer", "Stock lead"] },
  "stock.add_product": { may: (a) => a.canManageProducts, who: ["lead"], says: ["owner or manager who has the Stock lead role"] },
  "stock.receive_delivery": { may: (a) => a.receiver, who: ["receiver"], says: ["Receiver"] },
  "stock.send_transfer": { may: (a) => a.requester && a.buyer, who: ["requester and buyer"], says: ["Requester and Buyer"] },
};
const ROLES = ["Requester", "Buyer", "Approver", "Receiver", "Stock lead"];

it("the Settings guide names the only person who may save it", async () => {
  const { owner, as, t, branchId } = await countBase();
  const email = "manager@example.com";
  await t.run((ctx) => addCountStaff(ctx, { email, tokenIdentifier: "manager", role: "manager", branchIds: [branchId], roles: {} }));
  const save = (person: typeof owner) => person.mutation(api.settings.settings.update, { business: { contactPhone: "+66 77 123 456" } });
  await expect(save(as(email, "manager"))).rejects.toThrow();
  await expect(save(owner)).resolves.toBeNull();
  expect(GUIDES["settings.phone"].who?.en).toBe("Only the owner");
});

it("every Stock guide names the people the server lets do it", async () => {
  const { t, owner, as, branchId } = await countBase(), access = new Map<Person, May>();
  const read = (person: typeof owner) => person.query(api.commerce.stock.access, { branchId });
  access.set("owner", await read(owner));
  for (const [name, [role, roles]] of Object.entries(PEOPLE)) {
    const email = `${name.replace(/\W+/g, ".")}@example.com`;
    await t.run((ctx) => addCountStaff(ctx, { email, tokenIdentifier: name, role, branchIds: [branchId], roles: Object.fromEntries(roles.map((item) => [item, true])) }));
    access.set(name as Person, await read(as(email, name)));
  }
  for (const [id, { may, who, says }] of Object.entries(NEEDS)) {
    const guide: Guide = GUIDES[id as keyof typeof NEEDS];
    expect([...access].flatMap(([person, granted]) => (may(granted) ? [person] : [])).sort(), id).toEqual([...who].sort());
    for (const words of says) expect(guide.who?.en, id).toContain(words);
    if (!says.length) expect(guide.who, id).toBeUndefined();
    // No role too many, and the same ones in Thai, by the names the Staff page shows.
    for (const role of ROLES) {
      const named = says.some((words) => words.includes(role));
      expect(guide.who?.en.includes(role) ?? false, `${id}: ${role}`).toBe(named);
      expect(guide.who?.th.includes(role) ?? false, `${id} in Thai: ${role}`).toBe(named);
    }
  }
});
