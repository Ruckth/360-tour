import { ClientOnly, useHydrated } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { Globe2 } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { VillaStrip } from "@/components/rooms/VillaStrip";
import { defaultLocale, isLocale, localizeHref } from "@/i18n/routing";
import { nightsBetweenIso } from "@/lib/booking/dates";
import { useStayDates } from "@/lib/booking/stay-dates";
import { useTourOpener } from "@/lib/interaction/use-modal-focus";
import { loadTourViewer, preloadTourViewer } from "@/lib/tour/preload";
import { useTourOpenTiming } from "@/lib/tour/use-tour-open-timing";
import type { PublicVilla } from "@/lib/villas";

const TourViewer = lazy(() => loadTourViewer().then((component) => ({ default: component })));

/** The home page's villas side by side; with both dates picked, each shows the whole stay. */
export function HomeVillas({ villas, booked }: {
  villas: PublicVilla[];
  /** Taken on at least one of the guest's chosen nights. */
  booked: (villa: PublicVilla) => boolean;
}) {
  const rawLocale = useLocale();
  const locale = isLocale(rawLocale) ? rawLocale : defaultLocale;
  const t = useTranslations("Booking");
  const villaT = useTranslations("Villa");
  const hydrated = useHydrated();
  const dates = useStayDates();
  const nights = dates.checkOut ? nightsBetweenIso(dates.checkIn, dates.checkOut) : 0;
  const [tour, setTour] = useState<PublicVilla>();
  const rememberTourOpener = useTourOpener(Boolean(tour));
  const { begin, cancel, finish } = useTourOpenTiming(false);
  return (
    <>
      <VillaStrip
        villas={villas.map((villa) => ({ ...villa, key: villa.id }))}
        nights={nights}
        label={t("villaOptions")}
        href={(villa) => localizeHref(`/rooms/${villa.id}`, locale)}
        taken={booked}
        takenLabel={t("legendBooked")}
        overlay={(villa) => (
          <button
            type="button"
            disabled={!hydrated}
            aria-haspopup="dialog"
            aria-label={villaT("explore360")}
            onClick={(event) => {
              rememberTourOpener(event.currentTarget);
              begin();
              setTour(villa);
            }}
            onFocus={preloadTourViewer}
            onPointerEnter={preloadTourViewer}
            onTouchStart={preloadTourViewer}
            className="grid size-11 place-items-center rounded-full text-white focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="grid size-8 place-items-center rounded-full bg-navy/80"><Globe2 className="size-4" aria-hidden="true" /></span>
          </button>
        )}
      />
      {tour ? (
        <ClientOnly fallback={null}>
          <Suspense fallback={null}>
            <TourViewer property={tour} onReady={finish} onClose={() => { cancel(); setTour(undefined); }} />
          </Suspense>
        </ClientOnly>
      ) : null}
    </>
  );
}
