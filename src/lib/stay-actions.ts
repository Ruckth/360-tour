import { stayCalendarFile, type StayCalendarEvent } from "@/lib/calendar/ics";
import { resort } from "@/lib/data/resort-config";

/** The resort in one line: the calendar event's location and the Maps search. */
export const resortLocation = `${resort.name}, ${resort.address}`;

/** Directions to the resort in Google Maps (My trip and the booking success pass). */
export const resortDirectionsHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(resortLocation)}`;

/** Downloads the stay's calendar file. A local file: nothing leaves the browser, and the file holds no link. */
export function downloadStayCalendar(event: Omit<StayCalendarEvent, "host" | "location">) {
  const text = stayCalendarFile({ ...event, host: window.location.hostname, location: resortLocation });
  const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "my-stay.ics";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
