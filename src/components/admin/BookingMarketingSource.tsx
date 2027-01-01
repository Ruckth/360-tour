import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronRight } from "lucide-react";
import { staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import type { MarketingAttribution } from "convex/shared/marketingAttribution";
import type { HeardFrom } from "convex/shared/heardFrom";
import Link from "@/platform/link";
import type { AppHref } from "@/platform/href";
import { Button } from "@/components/ui/button";
import { ExpandableContent } from "@/components/ui/expandable";
import { Spinner } from "@/components/ui/spinner";
import { HeardFromChips } from "./HeardFromChips";
import { HEARD_FROM_LABELS } from "./heard-from";

const EVIDENCE: Record<MarketingAttribution["evidence"], string> = {
  tracked: "Tracked visit",
  current_link: "Link from this visit only (measurement wasn’t on)",
};

/** The Dashboard drilled to one campaign (the dashboard's own deep-link contract). */
const campaignResultsHref = (campaignId: string): AppHref => `/admin/marketing/dashboard?breakdown=campaign&campaign=${encodeURIComponent(campaignId)}`;

/**
 * Release 3a: which of our links brought a web or web-chat booking. Nothing when it has no snapshot.
 * `resultsLink`: people who can open Marketing get a link to the campaign's results.
 */
export function BookingMarketingSource({ attribution, resultsLink = false }: { attribution: MarketingAttribution | null; resultsLink?: boolean }) {
  if (!attribution) return null;
  const { last, first, evidence } = attribution;
  const details = last ? [last.campaignName, last.placement].filter(Boolean).join(" · ") : "";
  const when = last?.touchedAt ? staffDateTime(last.touchedAt) : "";
  return (
    <span className="mt-1.5 block" data-testid="booking-marketing-source">
      {last ? (
        <span className="block">
          <span className="font-mono">/{last.slug}</span> · {last.source} / {last.medium}
        </span>
      ) : (
        <span className="block">No link in the last 30 days</span>
      )}
      {details ? <span className="block text-muted-foreground">{details}</span> : null}
      {last ? <span className="block text-muted-foreground">{[when, EVIDENCE[evidence]].filter(Boolean).join(" · ")}</span> : null}
      {first && last && first.linkId !== last.linkId ? (
        <span className="block text-muted-foreground">
          First seen via <span className="font-mono">/{first.slug}</span>
        </span>
      ) : null}
      {last && resultsLink ? (
        <Link
          href={campaignResultsHref(last.campaignId)}
          className="-my-1 inline-flex min-h-8 items-center gap-0.5 rounded text-[0.8125rem] font-medium underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          Campaign results
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      ) : null}
    </span>
  );
}

/**
 * What the guest told staff about how they heard of us, for a stay with no tracked link. With no
 * answer the chips show straight away (one tap saves); with one, it reads as a line with Change.
 * Tapping the picked chip clears it. Every change lands in the booking history.
 */
export function BookingHeardFrom({ bookingId, heardFrom }: { bookingId: Id<"bookings">; heardFrom: HeardFrom | null }) {
  const setHeardFrom = useMutation(api.bookings.commands.setHeardFrom.setHeardFrom);
  const id = useId();
  const [changing, setChanging] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const open = heardFrom === null || changing;

  async function choose(next: HeardFrom | null) {
    setPending(true);
    setError("");
    setSaved("");
    try {
      await setHeardFrom({ bookingId, heardFrom: next });
      setSaved(next ? `Saved: ${HEARD_FROM_LABELS[next]}.` : "Answer cleared.");
      if (next) setChanging(false);
    } catch (err) {
      setError(errorText(err, "Couldn’t save. Try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-2 grid gap-1.5" data-testid="booking-heard-from">
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <span id={`${id}-label`} className="text-[0.8125rem] text-muted-foreground">
          Heard from
        </span>
        {heardFrom && !changing ? <span className="font-medium">{HEARD_FROM_LABELS[heardFrom]}</span> : null}
        {heardFrom ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-my-1 h-8 px-2 text-[0.8125rem] text-muted-foreground"
            aria-expanded={changing}
            aria-controls={`${id}-chips`}
            disabled={pending}
            onClick={() => setChanging((current) => !current)}
          >
            {changing ? "Done" : "Change"}
          </Button>
        ) : null}
        {pending ? <Spinner label="Saving" className="size-3.5" /> : null}
      </div>
      <ExpandableContent open={open} id={`${id}-chips`}>
        <HeardFromChips labelledBy={`${id}-label`} value={heardFrom} onChange={(next) => void choose(next)} disabled={pending} className="pb-0.5" />
      </ExpandableContent>
      {error ? <p role="alert" className="text-[0.8125rem] text-destructive">{error}</p> : null}
      {/* The answer line already shows what was saved; screen readers still hear it. */}
      <p role="status" className="sr-only">{saved}</p>
    </div>
  );
}
