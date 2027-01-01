import type { useTranslations } from "use-intl";
import { stayCalendarFile } from "@/lib/calendar/ics";
import { resort } from "@/lib/data/resort-config";

/** The resort in one line: the calendar event's location. */
const resortLocation = (address: string) => `${resort.name}, ${address}`;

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
export function downloadStayCalendar(stay: CalendarStay, t: ReturnType<typeof useTranslations<"Stay">>, address: string) {
  const times = t("calendarTimes", { checkIn: stay.checkInLocal, checkOut: stay.checkOutLocal });
  const text = stayCalendarFile({
    calendarId: stay.calendarId, host: window.location.hostname, sequence: stay.calendarSequence,
    checkIn: stay.checkIn, checkInLocal: stay.checkInLocal, checkOut: stay.checkOut, checkOutLocal: stay.checkOutLocal,
    summary: t("calendarSummary", { villa: stay.propertyName ?? "" }),
    location: resortLocation(address),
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
