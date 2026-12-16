import { api } from "convex/_generated/api";
import { useQueryStatus } from "@/shared/convex/use-query-status";

/**
 * The signed-in guest's invite (`invites.mine`), or undefined while it loads or when it
 * failed. A failed read hides the invite tab and tile instead of breaking the account around them.
 */
export function useMyInvite() {
  const mine = useQueryStatus(api.marketing.invites.mine, {});
  return mine.status === "success" ? mine.data : undefined;
}
