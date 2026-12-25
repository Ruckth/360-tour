import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { closesDesk, CUSTOMER_PERMISSIONS, customerPermissionsFor, startingAccess, type CustomerPermission } from "convex/shared/customerPermissions";
import { accessChanges, REFUND_RULES, type CashierRules } from "convex/shared/staffTypes";
import { personLabel } from "@/components/admin/person-label";
import { MARKETING_ROLE_LABELS, VISIT_TEAM_LABEL } from "@/components/admin/staff-access";

export type Person = FunctionReturnType<typeof api.visits.access.people>[number];

export const nameOf = (person: Pick<Person, "name" | "email">) => person.name || personLabel(person.email);

/** Someone with their own list and no Checkout. */
export const isVisitTeam = (person: Pick<Person, "role" | "access">) => closesDesk(person.role, person.access ?? undefined);

/** One short line under a name: how they are set up, never a role. */
export function setupOf(person: Person) {
  if (person.role === "owner") return "Everything";
  const kind = person.access === null ? "Today’s rules" : isVisitTeam(person) ? VISIT_TEAM_LABEL : "Own list";
  return person.claimed ? kind : person.expired ? `${kind} · invite expired` : `${kind} · invited`;
}

/** "8 of 15" for someone with their own list. */
export const countOf = (person: Person) => `${person.permissions.length} of ${CUSTOMER_PERMISSIONS.length}`;

/** The list after one switch. Refunding needs seeing money, so it goes with it. */
export function withSwitch(list: readonly CustomerPermission[], key: CustomerPermission, on: boolean): CustomerPermission[] {
  if (on) return [...list.filter((entry) => entry !== key), key];
  return list.filter((entry) => entry !== key && !(key === "money" && entry === "refund"));
}

/** Why a switch can't be moved for this person, or null. */
export function switchHeld(person: Pick<Person, "locked" | "permissions">, key: CustomerPermission): string | null {
  if (person.locked.includes(key)) return "Managers always have this.";
  if (key === "refund" && !person.permissions.includes("money")) return "Needs “See money” first.";
  return null;
}

/** The person as they will be once `access` is saved. */
export const withAccess = (person: Person, access: CustomerPermission[] | null, villas?: Person["registrationPropertyIds"]): Person => ({
  ...person, access, permissions: customerPermissionsFor(person.role, access ?? undefined), registrationPropertyIds: villas ?? person.registrationPropertyIds,
});

const registers = (person: Person) => ({ registersGuests: person.registrationPropertyIds.length > 0 });

/** The first list of someone without one: what they can do today. `rules`: the shop's own for cashiers, as an owner reads them. */
export const firstList = (person: Person, rules: CashierRules): CustomerPermission[] => person.role === "owner" ? []
  : startingAccess(person.role, { ...registers(person), refunds: REFUND_RULES.every((rule) => rules[rule] === "cashier") });

/** What saving `access` gives and takes from this person, compared with what they have now. */
export const changesFor = (person: Person, rules: CashierRules, access: readonly CustomerPermission[]) => person.role === "owner" ? { gains: [], loses: [] }
  : accessChanges(person.role, rules, person.access ?? undefined, access, registers(person));

/** One line on the access this person has beside their list, which no switch here changes; null without any. */
export function otherAccess(person: Person): string | null {
  const { marketing, stock } = person.other;
  const noSales = person.access !== null && !person.permissions.includes("money");
  const has = [marketing ? `Marketing (${MARKETING_ROLE_LABELS[marketing]}${noSales ? ", without sales" : ""})` : null, stock ? "Stock" : null].filter((part) => part !== null);
  return has.length ? `Also has ${has.join(" and ")}. ${marketing ? "Marketing is set in Settings › Team." : ""}${marketing && stock ? " " : ""}${stock ? "Stock is set in Stock." : ""}` : null;
}
