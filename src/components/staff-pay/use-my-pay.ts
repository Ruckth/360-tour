import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";

/**
 * Whether the signed-in person has My pay: staff pay and the owner's self-view are on, and this login is linked to an
 * active staff record with a team role. Turns on the "My pay" links, which render only inside the signed-in admin
 * shell; the server checks again on every read.
 */
export function useMyPayAvailable(): boolean {
  return useQuery(api.services.pay.me.available, {}) === true;
}
