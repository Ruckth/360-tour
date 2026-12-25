import type { CustomerPermission } from "../../convex/shared/customerPermissions";

/**
 * The invented staff of the customer visit fixture (tests/browser/customer-visit.html).
 * Today the desk has only the roles owner, manager and cashier: a nurse, a doctor, a therapist and a front desk
 * are people who do that job while holding one of those roles.
 */
export type VisitGrant = {
  email: string;
  name: string;
  role: "owner" | "manager" | "cashier";
  /** May see and add guest registrations of the villas (staffGrants.registrationPropertyIds). */
  registersGuests?: true;
  /** The therapist profile this account performs services as (the assigned-services pages). */
  performs?: "Ploy" | "Mali" | "Dr. Krit";
  /**
   * The person's list on the customer visit page, as in the preview. Written only with a switch on
   * (`switches=`), so the pages stay as today by default. No list = today's rules. A list without `money`
   * also makes the person a Visit team member (role cashier, no till).
   */
  access?: readonly CustomerPermission[];
};

export const VISIT_PEOPLE = {
  owner: { email: "narin@example.com", name: "Narin", role: "owner" },
  nurse: { email: "ploy@example.com", name: "Ploy", role: "manager", performs: "Ploy", access: ["care", "note", "healthSee", "healthAdd", "photoSee", "photoAdd", "forms", "book"] },
  doctor: { email: "krit@example.com", name: "Dr. Krit", role: "manager", performs: "Dr. Krit", access: ["care", "note", "healthSee", "healthAdd", "photoSee"] },
  therapist: { email: "mali@example.com", name: "Mali", role: "cashier", performs: "Mali", access: ["care", "treat", "note", "photoAdd", "forms"] },
  frontdesk: { email: "fern@example.com", name: "Fern", role: "cashier", access: ["note", "forms", "ids", "book", "money"] },
  manager: { email: "anan@example.com", name: "Anan", role: "manager", registersGuests: true },
  cashier: { email: "beam@example.com", name: "Beam", role: "cashier" },
} as const satisfies Record<string, VisitGrant>;

export type VisitPerson = keyof typeof VISIT_PEOPLE;

/**
 * `day`: Wednesday 23 December 2026, 09:30 in Bangkok, with every invented customer.
 * `quiet`: the same people and history, and nothing booked for today.
 */
export const VISIT_SCENARIOS = ["day", "quiet"] as const;
export type VisitScenario = (typeof VISIT_SCENARIOS)[number];

/**
 * Which switches of the customer visit page are on. `on`: the page. `health` and `tax`: the page and that
 * part (`tax` also lets papers be sent). `all`: all three. Any but `off` also gives the people their lists (`access`).
 */
export const VISIT_SWITCHES = {
  off: [],
  on: ["CUSTOMER_VISIT_ENABLED"],
  health: ["CUSTOMER_VISIT_ENABLED", "HEALTH_RECORDS_ENABLED"],
  tax: ["CUSTOMER_VISIT_ENABLED", "TAX_DOCUMENTS_ENABLED", "GUEST_RECEIPT_LINKS_ENABLED"],
  all: ["CUSTOMER_VISIT_ENABLED", "HEALTH_RECORDS_ENABLED", "TAX_DOCUMENTS_ENABLED", "GUEST_RECEIPT_LINKS_ENABLED", "CUSTOMER_ERASE_ENABLED"],
  /** The page, and erasing a customer. */
  erase: ["CUSTOMER_VISIT_ENABLED", "CUSTOMER_ERASE_ENABLED"],
} as const;
export type VisitSwitches = keyof typeof VISIT_SWITCHES;

/** The fixture's "now", on the page (customer-visit.html) and in the database. */
export const VISIT_NOW = Date.parse("2026-12-23T09:30:00+07:00");
