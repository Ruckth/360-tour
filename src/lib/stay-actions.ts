import type { useTranslations } from "use-intl";
import { stayCalendarFile } from "@/lib/calendar/ics";
import { resort } from "@/lib/data/resort-config";

/** The resort in one line: the calendar event's location and the Maps search. */
export const resortLocation = `${resort.name}, ${resort.address}`;

/** Directions to the resort in Google Maps (My trip and the booking success pass). */
export const resortDirectionsHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(resortLocation)}`;

/** What My trip and the success page's pass both know about a stay; `reference` is set only when there is one. */
export type CalendarStay = {
  calendarId: string;
  calendarSequence: number;
  checkIn: string;
  checkInLocal: string;
  checkOut: string;
  checkOutLocal: string;
  propertyName?: string;
  reference?: string | null;
};

/**
 * Downloads the stay's calendar file, worded the same on both pages. A local file: nothing leaves the
 * browser, and the file holds no link.
 */
export function downloadStayCalendar(stay: CalendarStay, t: ReturnType<typeof useTranslations<"Stay">>) {
  const times = t("calendarTimes", { checkIn: stay.checkInLocal, checkOut: stay.checkOutLocal });
  const text = stayCalendarFile({
    calendarId: stay.calendarId, host: window.location.hostname, sequence: stay.calendarSequence,
    checkIn: stay.checkIn, checkInLocal: stay.checkInLocal, checkOut: stay.checkOut, checkOutLocal: stay.checkOutLocal,
    summary: t("calendarSummary", { villa: stay.propertyName ?? "" }),
    location: resortLocation,
    description: stay.reference ? `${times}\n${t("reference", { reference: stay.reference })}` : times,
  });
  const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "my-stay.ics";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
