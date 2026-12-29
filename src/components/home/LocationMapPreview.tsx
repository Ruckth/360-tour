import { ExternalLink, MapPin } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { mapsEmbedSrc, mapsSearchHref } from "@/lib/contact-links";

/**
 * Where the resort is, by its address: the app holds no map point it can vouch for, and no photo of the
 * place. The Google map loads only when asked for.
 */
export function LocationMapPreview({
  resortName,
  address,
  openInMapsLabel,
  showInteractiveMapLabel,
}: {
  resortName: string;
  address: string;
  openInMapsLabel: string;
  showInteractiveMapLabel: string;
}) {
  const [interactive, setInteractive] = useState(false);

  return (
    <div className="space-y-3">
      <div className="relative min-h-[320px] overflow-hidden rounded-2xl border border-border bg-muted shadow-sm">
        {interactive ? (
          <iframe
            title={`${resortName} Google Map, ${address}`}
            src={mapsEmbedSrc(address)}
            className="h-[320px] w-full"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
            allowFullScreen
          />
        ) : (
          <div data-testid="location-card" className="flex min-h-[320px] flex-col items-center justify-center gap-4 p-6 text-center">
            <span className="flex size-14 items-center justify-center rounded-full bg-gold/10">
              <MapPin aria-hidden="true" className="size-6 text-gold" />
            </span>
            <div>
              <p className="font-serif text-xl font-semibold text-foreground">{resortName}</p>
              <p className="mt-1 text-sm text-muted-foreground">{address}</p>
            </div>
            <Button type="button" variant="outline" onClick={() => setInteractive(true)} className="min-h-11 rounded-full">
              {showInteractiveMapLabel}
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a
          href={mapsSearchHref(address)}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="location-directions-link"
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
        >
          <MapPin className="h-4 w-4 text-gold" aria-hidden="true" />
          <span>{openInMapsLabel}</span>
          <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
