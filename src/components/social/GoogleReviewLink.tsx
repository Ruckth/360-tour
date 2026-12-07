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

/**
 * "Read our reviews on Google" (or "Review us on Google") as a plain link to our own listing.
 * No Google script and no request to Google until the guest taps it. Renders nothing without a
 * saved Google listing or review-form link, so a missing setting never shows an empty or made-up rating.
 */
export function GoogleReviewLink({
  href,
  kind = "read",
  className,
}: {
  href: string | null | undefined;
  kind?: "read" | "write";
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
      className={cn(
        "inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      {t(kind)}
      <ExternalLink className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only"> {t("newTab")}</span>
    </a>
  );
}

/** The villa page's "Read our reviews on Google", from the live settings. */
export function VillaGoogleReviews({ className }: { className?: string }) {
  const links = useGoogleReviewLinks();
  return <GoogleReviewLink href={links?.readUrl} className={className} />;
}
