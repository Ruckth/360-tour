import { resortDateTime } from "convex/shared/time";

/**
 * "Add to calendar" for a stay (shop plan W2a-1, contract C): one iCalendar (RFC 5545) event. Times are
 * UTC instants worked out from the resort clock (fixed UTC+7), so every calendar app shows the right
 * local time wherever the guest is. The UID is stable for the stay and SEQUENCE follows its edits, so a
 * newer download replaces the older copy. Text is escaped and long lines folded. Pure: the page turns
 * the text into a file. Never put a secret link in it: calendars sync to other services.
 */
export type StayCalendarEvent = {
  /** Stable and opaque for the stay (the trip view's `calendarId`); the domain part is added here. */
  calendarId: string;
  /** Domain for the UID, the site's own host. */
  host: string;
  sequence: number;
  checkIn: string;
  checkInLocal: string;
  checkOut: string;
  checkOutLocal: string;
  summary: string;
  location?: string;
  description?: string;
};

/** TEXT value escaping (RFC 5545 §3.3.11): backslash, semicolon, comma and line breaks. */
export function icsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** A UTC DATE-TIME (`20270112T070000Z`). */
export function icsUtc(instant: number): string {
  return new Date(instant).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

const encoder = new TextEncoder();

/** Lines over 75 octets continue after CRLF and a space (§3.1), never inside a character. */
export function foldIcsLine(line: string): string {
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    // The space that starts a continuation line counts toward its 75.
    if (size + bytes > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function stayCalendarFile(event: StayCalendarEvent, stamp = Date.now()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//My trip//Stay//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${icsText(`stay-${event.calendarId}@${event.host}`)}`,
    `SEQUENCE:${Math.max(0, Math.trunc(event.sequence))}`,
    `DTSTAMP:${icsUtc(stamp)}`,
    `DTSTART:${icsUtc(resortDateTime(event.checkIn, event.checkInLocal))}`,
    `DTEND:${icsUtc(resortDateTime(event.checkOut, event.checkOutLocal))}`,
    `SUMMARY:${icsText(event.summary)}`,
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    ...(event.description ? [`DESCRIPTION:${icsText(event.description)}`] : []),
    // A stay spans days: show it without marking the guest busy for all of them.
    "TRANSP:TRANSPARENT",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
