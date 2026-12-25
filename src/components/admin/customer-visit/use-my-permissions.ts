import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useStaffAccess } from "@/components/admin/staff-access";

const lists = new Map<string, readonly CustomerPermission[]>();

/** One array for the same switches, however often they come in: what is kept ready is let go only when they change. */
function kept(list: readonly CustomerPermission[]) {
  const key = list.join(), known = lists.get(key);
  if (!known) lists.set(key, list);
  return known ?? list;
}

/**
 * The signed-in person's own switches on the customer pages, live. They come with their sign-in, so no page waits
 * for them. Empty: the pages aren't open to them, or are off.
 */
export const useMyPermissions = () => kept(useStaffAccess().customerPermissions ?? []);
