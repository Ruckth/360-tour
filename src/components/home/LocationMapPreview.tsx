import { Copy, ExternalLink, MapPin } from "lucide-react";
import { useCopyAddress } from "@/components/global/use-copy-address";

const action = "inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40";

/**
 * Where the resort is: its address on a plain card, as the app holds no photo of the place and no map
 * point it can vouch for. The map opens only by the Google Maps link staff saved; without one the
 * address can be copied.
 */
export function LocationMapPreview({
  resortName,
  address,
  mapsUrl,
  openInMapsLabel,
}: {
  resortName: string;
  address: string;
  mapsUrl: string;
  openInMapsLabel: string;
}) {
  const copy = useCopyAddress(address);

  return (
    <div data-testid="location-card" className="flex min-h-[320px] flex-col items-center justify-center gap-4 rounded-2xl border border-border bg-muted p-6 text-center shadow-sm">
      <span className="flex size-14 items-center justify-center rounded-full bg-gold/10">
        <MapPin aria-hidden="true" className="size-6 text-gold" />
      </span>
      <div>
        <p className="font-serif text-xl font-semibold text-foreground">{resortName}</p>
        <p className="mt-1 text-sm text-muted-foreground">{address}</p>
      </div>
      {mapsUrl ? (
        <a href={mapsUrl} target="_blank" rel="noopener noreferrer" data-testid="location-directions-link" className={action}>
          <MapPin className="size-4 text-gold" aria-hidden="true" />
          <span>{openInMapsLabel}</span>
          <ExternalLink className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </a>
      ) : (
        <button type="button" onClick={copy.copy} className={action}>
          <Copy className="size-4 text-gold" aria-hidden="true" />
          <span aria-live="polite">{copy.label}</span>
        </button>
      )}
    </div>
  );
}
