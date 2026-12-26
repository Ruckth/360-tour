/**
 * Every search parameter the dashboard route keeps; dashboard-url.ts reads them. Apart from it, because the route's own
 * code is in the script every page loads, a guest's too, and that file brings the whole report along.
 */
export const DASHBOARD_SCOPE_FIELDS = ["from", "to", "preset", "basis", "property", "touch", "breakdown", "source", "campaign", "link", "told", "sort", "dir"] as const;
