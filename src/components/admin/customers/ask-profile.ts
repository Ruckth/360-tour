import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { customerLens } from "convex/shared/customerLens";
import { resortTodayIso } from "convex/shared/time";
import { useContext, useEffect } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useAskBeforePage, type AskEarly } from "@/shared/convex/kept-queries";
import { canOpenCustomers, type StaffAccessView } from "../admin-access";
import type { ProfileTab } from "./customer-ui";
import { ProfileTabsOnly } from "./use-profile-data";

/**
 * What a customer's page and quick view read once they know who it is, asked together with the customer: each with the
 * arguments of the part that shows it (use-profile-data, CustomerTags, CustomerTransactions, ProfileBills), and only
 * what this person's own account opens. That is the same rule as the server's (shared/customerLens); value scores, which
 * need a grant the account does not name, are not among them.
 */
export function askProfile(ask: AskEarly, customerId: Id<"customers">, access: StaffAccessView, tab: ProfileTab = "transactions") {
  // Whose own list reaches some customers only learns first whether it reaches this one.
  if (access.ownList || !canOpenCustomers(access)) return;
  const { role, companyScope, capabilities } = access, today = resortTodayIso();
  const lens = customerLens({ role, companyScope, capabilities, finance: false });
  if (lens.money) ask(api.pos.customerValue.customerValue, { customerId, today });
  if (lens.due || lens.money) ask(api.pos.customerHistory.customerUnpaid, { customerId, today });
  if (lens.due) ask(api.pos.customerHistory.customerBalances, { customerId, today });
  if (lens.queues) ask(api.pos.customerFollowUps.customerChase, { customerId, today });
  if (lens.tagsView) ask(api.pos.customerTags.customerTags, { customerId });
  if (lens.money && tab === "transactions") ask(api.pos.customerHistory.customerTransactions, { customerId, cursor: null, kind: null, today });
  if (capabilities.checkout) ask(api.pos.customers.customerOpenBills, { customerId, paginationOpts: { numItems: 1, cursor: null } });
}

/** `waiting`: the customer is on its way. The customer visit page asks for its own tabs (load/ask-ahead). */
export function useAskProfile(customerId: Id<"customers">, waiting: boolean, tab?: ProfileTab) {
  const askBefore = useAskBeforePage(), access = useStaffAccess(), visitPage = useContext(ProfileTabsOnly) !== null;
  const on = waiting && !visitPage;
  // After KeptQueriesProvider has opened, which it does in a layout effect of its own.
  useEffect(() => {
    if (on) askProfile(askBefore(), customerId, access, tab);
  }, [on, askBefore, customerId, access, tab]);
}
