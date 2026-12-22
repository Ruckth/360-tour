import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useSyncExternalStore } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useResortBusinessDate } from "@/shared/format/dates";

const noSubscribe = () => () => {};

/** Short links live on the site the admin is served from. Empty during server render. */
export function useSiteOrigin() {
  return useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");
}

/**
 * The saved "Review us on Google" form link for desk staff (null when none is saved, undefined while
 * loading or for a role that opens no desk page).
 */
export function useReviewRequestLink(enabled = true) {
  const access = useStaffAccess();
  return useQuery(api.settings.googleReviews.reviewRequestLink, enabled && access.capabilities.operations ? {} : "skip");
}

/**
 * Coupons a guest can use today and published links, for people with Marketing access (null for
 * everyone else, undefined while loading). `enabled: false` waits until a menu opens.
 */
export function useShareables(enabled = true) {
  const canMarketing = useStaffAccess().capabilities.marketing;
  const today = useResortBusinessDate();
  const result = useQuery(api.marketing.touchpoints.shareables, enabled && canMarketing ? { today } : "skip");
  return canMarketing ? result : null;
}
