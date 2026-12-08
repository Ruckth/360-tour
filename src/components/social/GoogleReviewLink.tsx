"use client";

import { api } from "convex/_generated/api";
import { googleReviewUrl } from "convex/shared/googleReviews";
import { useQuery } from "convex/react";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "@/platform/intl";
import { cn } from "@/lib/utils";

/** The owner's Google review links while the `googleReviewLink` switch is on; null when off, undefined while loading. */
export function useGoogleReviewLinks() {
  return useQuery(api.settings.googleReviews.publicLinks, {});
}

const STYLES = {
  button: "min-h-11 gap-2 rounded-lg border border-border bg-card px-4 py-2 font-semibold text-foreground hover:bg-muted",
  // The site footer's link list.
  text: "gap-1.5 rounded-sm hover:text-foreground",
} as const;

/**
 * N4: `review_link_opened`, with no URL. The tracker loads on the tap instead of being imported here,
 * so the footer (in the entry chunk admin pages share) adds no tracker import of its own. It sends
 * nothing unless the guest said Yes to measurement and the owner's `guestCommerceAnalytics` switch is on.
 */
function trackReviewLinkOpened() {
  void import("@/lib/marketing/analytics")
    .then(({ trackGuestEvent }) => trackGuestEvent("review_link_opened", { surface: "public" }))
    .catch(() => undefined);
}

/**
 * "Read our reviews on Google" (or "Review us on Google") as a plain link to our own listing.
 * No Google script and no request to Google until the guest taps it. Renders nothing without a
 * saved Google listing or review-form link, so a missing setting never shows an empty or made-up rating.
 */
export function GoogleReviewLink({
  href,
  kind = "read",
  variant = "button",
  className,
}: {
  href: string | null | undefined;
  kind?: "read" | "write";
  variant?: keyof typeof STYLES;
  className?: string;
}) {
  const t = useTranslations("GoogleReviews");
  const url = href ? googleReviewUrl(href, kind === "read" ? "readUrl" : "writeUrl") : null;
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={trackReviewLinkOpened}
      className={cn(
        "inline-flex items-center text-sm transition focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        STYLES[variant],
        className,
      )}
    >
      {t(kind)}
      <ExternalLink className={cn("shrink-0 text-muted-foreground", variant === "text" ? "size-3.5" : "size-4")} aria-hidden="true" />
      <span className="sr-only"> {t("newTab")}</span>
    </a>
  );
}

/** The villa page's "Read our reviews on Google", from the live settings. */
export function VillaGoogleReviews({ className }: { className?: string }) {
  const links = useGoogleReviewLinks();
  return <GoogleReviewLink href={links?.readUrl} className={className} />;
}
