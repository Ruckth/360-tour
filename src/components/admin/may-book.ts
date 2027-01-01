import { useStaffAccess } from "@/components/admin/staff-access";

/** Whether this person may change stays and massages, as the server asks: only people with their own list need the switch for it. */
export function useMayBook() {
  const { ownList, customerPermissions } = useStaffAccess();
  return !ownList || !customerPermissions || customerPermissions.includes("book");
}
