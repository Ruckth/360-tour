import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortTodayIso } from "convex/shared/time";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { answered, asker, type Client } from "./ask-ahead";

/**
 * What the Money and Profile tabs ask first, asked as their tab is pressed: with the arguments of the part that
 * shows it, or it is asked twice (tests/browser/customer-visit-ahead.spec.ts). The Files tab is never here: what is
 * in it goes on record as opened.
 */
export function askMoney(client: Client, customerId: Id<"customers">, access: StaffAccessView) {
  const ask = asker(client), today = resortTodayIso();
  ask(api.pos.customerMoney.transactions, { customerId, cursor: null, kind: null, today });
  ask(api.pos.customerMoney.unpaid, { customerId, today });
  ask(api.pos.customerMoney.balances, { customerId, today });
  ask(api.pos.taxDocuments.list, { customerId, limit: 30, seenOn: today });
  if (access.customerSwitches?.tax) ask(api.pos.customerCompanies.list, { customerId });
}

/** The profile asks for its parts only once it knows what this person may see of it (customers/use-profile-data). */
export function askProfile(client: Client, customerId: Id<"customers">, permissions: readonly CustomerPermission[], access: StaffAccessView) {
  const ask = asker(client), today = resortTodayIso();
  ask(api.pos.customers.getCustomer, { customerId, seenOn: today });
  const lens = answered(client, api.pos.customers.customerLens, {});
  if (!lens) return;
  if (lens.money) ask(api.pos.customerValue.customerValue, { customerId, today });
  if (lens.due || lens.money) ask(api.pos.customerHistory.customerUnpaid, { customerId, today });
  if (lens.due) ask(api.pos.customerHistory.customerBalances, { customerId, today });
  if (lens.queues) ask(api.pos.customerFollowUps.customerChase, { customerId, today });
  if (lens.tagsView) ask(api.pos.customerTags.customerTags, { customerId });
  if (permissions.includes("money")) ask(api.pos.customerMoney.unpaid, { customerId, today });
  if (access.capabilities.checkout) ask(api.pos.customers.customerOpenBills, { customerId, paginationOpts: { numItems: 1, cursor: null } });
  if (lens.contact) ask(api.pos.customerHistory.customerTimeline, { customerId, cursor: null, only: "activity" });
}
