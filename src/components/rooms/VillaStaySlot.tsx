import { CalendarDays } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { useStayDates } from "@/lib/booking/stay-dates";
import type { PublicVilla } from "@/lib/villas";
import { formatPickerDate } from "@/shared/format/dates";

// The calendar, its taken nights and the total load when the price card comes near or a date is tapped.
const VillaStay = lazy(() => import("./VillaStay").then((module) => ({ default: module.VillaStay })));

/** The free nights of one villa in its price card. */
export function VillaStaySlot({ property }: { property: PublicVilla }) {
  const [wanted, setWanted] = useState<"no" | "near" | "tapped">("no");
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = host.current;
    if (!node || wanted !== "no" || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setWanted("near"); }, { rootMargin: "300px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [wanted]);
  const fields = <DateFields onTap={() => setWanted("tapped")} />;
  return (
    <div ref={host} data-testid="villa-stay" className="mt-4 min-w-0">
      {wanted === "no" ? fields : (
        // Its code may be gone after a deploy: the fields stay and Book still works.
        <InlineErrorBoundary message="" resetKey={property.id} renderFallback={() => fields}>
          <Suspense fallback={fields}><VillaStay property={property} open={wanted === "tapped"} /></Suspense>
        </InlineErrorBoundary>
      )}
    </div>
  );
}

/** The two date fields before the calendar is there. */
function DateFields({ onTap }: { onTap: () => void }) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const dates = useStayDates();
  return (
    <div className="grid grid-cols-2 gap-3">
      {([["checkIn", dates.checkIn], ["checkOut", dates.checkOut]] as const).map(([field, value]) => (
        <div key={field} className="min-w-0 space-y-2">
          <p className="text-sm font-medium leading-none">{t(field)}</p>
          <Button type="button" variant="outline" className="h-12 w-full justify-start px-3 text-left font-medium" aria-label={t(field)} onClick={onTap}>
            <CalendarDays aria-hidden className="text-muted-foreground" />
            <span className="min-w-0 truncate">{value ? formatPickerDate(value, locale) : ""}</span>
          </Button>
        </div>
      ))}
    </div>
  );
}
