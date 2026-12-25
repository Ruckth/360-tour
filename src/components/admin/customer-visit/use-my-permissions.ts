import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useStaffAccess } from "@/components/admin/staff-access";

const NONE: readonly CustomerPermission[] = [];

/**
 * The signed-in person's own switches on the customer pages, live. They come with their sign-in, so no page waits
 * for them. Empty: the pages aren't open to them, or are off.
 */
export const useMyPermissions = () => useStaffAccess().customerPermissions ?? NONE;
