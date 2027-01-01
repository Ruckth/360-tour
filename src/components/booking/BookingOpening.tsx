import { useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslations } from "use-intl";
import { BookingDatePickerSkeleton } from "@/components/booking/BookingFunnelChrome";
import { BookingStepNav } from "@/components/booking/BookingStepNav";
import { VillaSelector } from "@/components/booking/VillaSelector";
import { AnalyticsConsentChoice } from "@/components/global/AnalyticsConsent";
import { Card } from "@/components/ui/card";
import type { BookingProperty } from "@/lib/booking/booking";

/** What the opening page hands the live one: where its villa cards were swiped to, and that a card had the focus. */
export type OpeningPlace = { left: number; focused: boolean };

const cards = (root: HTMLElement | null) => root?.querySelector<HTMLElement>("[data-villa-strip]");

/**
 * The booking page while its live data is on its way: the villas the server knew when it made the page, in their
 * final place. A villa tapped here is the one chosen when the live page takes over; nothing can be sent from here.
 */
export function BookingOpening({ villas, selected, named, onSelect, place }: {
  villas: BookingProperty[];
  selected: string;
  named?: string;
  onSelect: (slug: string) => void;
  place: RefObject<OpeningPlace>;
}) {
  const t = useTranslations("Booking");
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const page = root.current;
    const kept = place;
    return () => {
      kept.current = { left: cards(page)?.scrollLeft ?? 0, focused: !!page?.contains(document.activeElement) };
    };
  }, [place]);
  return (
    <div ref={root} className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <div className="mb-4 md:mb-8">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold-text">{t("directBooking")}</p>
        <h1 className="mt-2 font-serif text-4xl font-semibold text-foreground md:mt-3">{t("reserveTitle")}</h1>
      </div>
      <p role="status" className="sr-only">{t("loadingInventory")}</p>
      <div className="grid gap-5 md:gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0 p-4 md:p-7">
          <BookingStepNav currentStep="select" highestAllowedStepIndex={0} onSelectStep={() => {}} />
          <div className="space-y-4 md:space-y-5">
            <VillaSelector properties={villas} selectedId={selected} named={named} availablePropertyIds={new Set(villas.map((villa) => villa.slug))} onSelect={(villa) => onSelect(villa.slug)} />
            <BookingDatePickerSkeleton />
          </div>
        </Card>
      </div>
      <AnalyticsConsentChoice inline className="mt-4 max-w-lg" />
    </div>
  );
}

/** Puts the live page's villa cards where the guest had them on the opening page. */
export function useOpeningPlace(root: RefObject<HTMLElement | null>, placeRef: RefObject<OpeningPlace>) {
  useLayoutEffect(() => {
    const { left, focused } = placeRef.current;
    placeRef.current = { left: 0, focused: false };
    if (left) cards(root.current)?.scrollTo({ left, behavior: "instant" });
    if (!focused) return;
    [...root.current?.querySelectorAll<HTMLElement>("[aria-pressed=true]") ?? []].find((card) => card.offsetParent)?.focus({ preventScroll: true });
  }, [root, placeRef]);
}
