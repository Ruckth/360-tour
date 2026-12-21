import { describe, expect, it } from "vitest";
import { CUSTOMER_SECTIONS, customerLens, customerLensValidator, type CustomerSection } from "convex/shared/customerLens";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import { canSeeCustomerStays, requireCustomerSection } from "../../convex/pos/private/customerAccess";

const ROLES: StaffRole[] = ["owner", "manager", "cashier", null];
const ALL = [...CUSTOMER_SECTIONS];
const EVERYTHING_BUT = (...off: CustomerSection[]) => ALL.filter((section) => !off.includes(section));
/**
 * Front desk (PR 6, D1 and D2): every desk role sees tags, adds or removes them, and opens Checkout's
 * quick view with its own sections. Cashiers get the quick view without full contact, as Checkout search.
 */
const DESK: CustomerSection[] = ["tagsView", "tagsEdit", "quickView", "quickContact", "quickStays", "quickDue", "quickBalances"];
const CASHIER_DESK = DESK.filter((section) => section !== "quickContact");
/** The sections only the Customers pages open: unchanged for branch staff by PR 6. */
const PAGES_ONLY = ALL.filter((section) => !DESK.includes(section));

/**
 * Every role × company scope × Finance combination, with the sections it opens. Only owners have
 * company scope today, so the owner rows with scope are the real Customers viewers; the manager row
 * with scope pins what the lens would give a company-wide manager (no merge).
 */
const TABLE: [StaffRole, boolean, boolean, CustomerSection[]][] = [
  ["owner", true, true, ALL],
  ["owner", true, false, EVERYTHING_BUT("finance")],
  ["owner", false, true, DESK],
  ["owner", false, false, DESK],
  ["manager", true, true, EVERYTHING_BUT("merge")],
  ["manager", true, false, EVERYTHING_BUT("merge", "finance")],
  ["manager", false, true, DESK],
  ["manager", false, false, DESK],
  ["cashier", true, true, CASHIER_DESK],
  ["cashier", true, false, CASHIER_DESK],
  ["cashier", false, true, CASHIER_DESK],
  ["cashier", false, false, CASHIER_DESK],
  [null, true, true, []],
  [null, true, false, []],
  [null, false, true, []],
  [null, false, false, []],
];

const viewer = (role: StaffRole, companyScope: boolean, finance: boolean) => ({ role, companyScope, capabilities: staffCapabilities(role), finance });

describe("customerLens", () => {
  it("covers every combination once", () => {
    const keys = TABLE.map(([role, scope, finance]) => `${role}:${scope}:${finance}`);
    expect(new Set(keys).size).toBe(ROLES.length * 2 * 2);
  });

  it.each(TABLE)("%s, company scope %s, finance %s", (role, companyScope, finance, open) => {
    const lens = customerLens(viewer(role, companyScope, finance));
    expect(Object.keys(lens).sort()).toEqual([...ALL].sort());
    expect(Object.keys(customerLensValidator.fields).sort()).toEqual([...ALL].sort());
    expect(ALL.filter((section) => lens[section]).sort()).toEqual([...open].sort());
  });

  it.each(TABLE)("keeps the rules it replaced: %s, company scope %s, finance %s", (role, companyScope, finance) => {
    const caps = staffCapabilities(role);
    const lens = customerLens(viewer(role, companyScope, finance));
    // Every Customers endpoint: the customers capability (its builder), then requireCompanyScope.
    const customersPage = caps.customers && companyScope;
    expect(lens.directory).toBe(customersPage);
    // canSeeCustomerStays: company scope and the customers capability.
    expect(lens.stays).toBe(companyScope && caps.customers);
    // canSeeFinance (company scope and serviceFinance), on endpoints that need the customers capability.
    expect(lens.finance).toBe(customersPage && finance);
    // requireAdjuster: company scope, then approve, on endpoints that need the customers capability.
    expect(lens.adjustCredit).toBe(customersPage && caps.approve);
  });

  it("gives branch staff the front desk only: quick view, tags to see and edit, never to manage, and no Customers page section", () => {
    for (const role of ["manager", "cashier"] as const) for (const finance of [true, false]) {
      const lens = customerLens(viewer(role, false, finance));
      expect(lens.quickView, role).toBe(true);
      expect(lens.tagsView && lens.tagsEdit, role).toBe(true);
      expect(lens.tagsManage, role).toBe(false);
      expect(lens.quickStays && lens.quickDue && lens.quickBalances, role).toBe(true);
      // Full contact as Checkout search gives it: managers yes, cashiers only masked.
      expect(lens.quickContact, role).toBe(role === "manager");
      // stays, due, contact and the rest stay closed, so canSeeCustomerStays and every page reader are unchanged.
      expect(PAGES_ONLY.filter((section) => lens[section]), role).toEqual([]);
    }
  });

  it("opens nothing for staff without a desk role", () => {
    for (const scope of [true, false]) for (const finance of [true, false]) {
      const lens = customerLens(viewer(null, scope, finance));
      expect(ALL.filter((section) => lens[section])).toEqual([]);
    }
  });

  it("never opens a Customers page section without the Customers pages", () => {
    for (const [role, scope, finance] of TABLE) {
      const lens = customerLens(viewer(role, scope, finance));
      for (const section of PAGES_ONLY) if (lens[section]) expect(lens.directory, `${role}:${section}`).toBe(true);
    }
  });
});

describe("requireCustomerSection", () => {
  const staff = (role: StaffRole, companyScope: boolean) => ({ role, companyScope, capabilities: staffCapabilities(role) });
  const refusal = (run: () => void) => {
    try { run(); return null; } catch (error) { return (error as { data?: unknown }).data; }
  };

  it("refuses staff without company scope with today's wording, for every Customers page section", () => {
    for (const role of ROLES) for (const section of PAGES_ONLY.filter((section) => section !== "finance") as Exclude<CustomerSection, "finance">[]) {
      expect(refusal(() => requireCustomerSection(staff(role, false), section)), `${role}:${section}`)
        .toBe("Customers is open to company-wide staff only until customers have branches.");
    }
  });

  it("lets an owner through every section, and refuses credit adjustments without approve as before", () => {
    for (const section of EVERYTHING_BUT("finance") as Exclude<CustomerSection, "finance">[]) {
      expect(refusal(() => requireCustomerSection(staff("owner", true), section)), section).toBeNull();
    }
    const noApprove = { role: "owner" as const, companyScope: true, capabilities: { ...staffCapabilities("owner"), approve: false } };
    expect(refusal(() => requireCustomerSection(noApprove, "adjustCredit"))).toBe("Adjusting credit needs a manager.");
  });

  it("lets branch staff through the front-desk sections only, and refuses tag management with today's wording", () => {
    for (const role of ["manager", "cashier"] as const) {
      for (const section of (role === "cashier" ? CASHIER_DESK : DESK) as Exclude<CustomerSection, "finance">[]) {
        expect(refusal(() => requireCustomerSection(staff(role, false), section)), `${role}:${section}`).toBeNull();
      }
      expect(refusal(() => requireCustomerSection(staff(role, false), "tagsManage")), role)
        .toBe("Customers is open to company-wide staff only until customers have branches.");
    }
    expect(refusal(() => requireCustomerSection(staff("cashier", false), "quickContact")))
      .toBe("Customers is open to company-wide staff only until customers have branches.");
  });

  it("keeps canSeeCustomerStays as company scope with the customers capability", () => {
    for (const role of ROLES) for (const companyScope of [true, false]) {
      const access = staff(role, companyScope);
      expect(canSeeCustomerStays(access), `${role}:${companyScope}`).toBe(companyScope && access.capabilities.customers);
    }
  });
});
