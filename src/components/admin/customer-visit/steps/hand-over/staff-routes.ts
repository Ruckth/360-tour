/**
 * The pages of signed-in staff. While this browser is handed to a customer, none of them may draw: the root
 * route puts the lock in front of exactly these. A new staff page goes here; tests/unit/staff-routes.test.ts
 * lists every route and fails on one it doesn't know.
 */
const STAFF_ROUTE = /^\/(admin|service-fulfillment|my-pay)(\/|$)/;

export const isStaffRoute = (routeId: string) => STAFF_ROUTE.test(routeId);
