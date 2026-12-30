import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import { describe, expect, it } from "vitest";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { askProfile } from "@/components/admin/customers/ask-profile";
import type { AskEarly } from "@/shared/convex/kept-queries";

const asks = (role: StaffRole, companyScope: boolean, more: Partial<StaffAccessView> = {}, tab?: "balances") => {
  const names: string[] = [];
  const ask = ((query: FunctionReference<"query">) => { names.push(getFunctionName(query).split(":")[1]!); }) as AskEarly;
  const access = { role, companyScope, branches: [], capabilities: staffCapabilities(role), ...more } as unknown as StaffAccessView;
  askProfile(ask, "customer" as Id<"customers">, access, tab);
  return names.sort();
};

describe("what a customer's page asks before it knows the customer", () => {
  it("is everything the page shows an owner, and the money table only for the tab that has it", () => {
    const all = ["customerBalances", "customerChase", "customerOpenBills", "customerTags", "customerTransactions", "customerUnpaid", "customerValue"];
    expect(asks("owner", true)).toEqual(all);
    expect(asks("owner", true, {}, "balances")).toEqual(all.filter((name) => name !== "customerTransactions"));
  });

  it("is nothing for somebody the page would turn away, or whose own list decides customer by customer", () => {
    expect(asks("manager", false)).toEqual([]);
    expect(asks("cashier", true)).toEqual([]);
    expect(asks(null, false)).toEqual([]);
    expect(asks("owner", true, { ownList: true })).toEqual([]);
  });
});
