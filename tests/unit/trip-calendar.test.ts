import { describe, expect, it } from "vitest";
import { foldIcsLine, icsText, icsUtc, stayCalendarFile, type StayCalendarEvent } from "@/lib/calendar/ics";

const stay: StayCalendarEvent = {
  calendarId: "0123456789abcdef0123456789abcdef",
  host: "resort.example",
  sequence: 3,
  checkIn: "2027-01-12",
  checkInLocal: "14:00",
  checkOut: "2027-01-14",
  checkOutLocal: "12:00",
  summary: "Stay at Pool Villa",
  location: "Resort, 1 Beach Road, Koh Samui",
  description: "Check-in from 14:00; check-out by 12:00\nReference: AB12",
};
const stamp = Date.UTC(2026, 11, 7, 8, 30, 15, 999);
const unfold = (text: string) => text.replace(/\r\n /g, "");
const property = (text: string, name: string) => unfold(text).split("\r\n").find((line) => line.startsWith(`${name}:`));

describe("stay calendar file (W2a-1)", () => {
  it("escapes text values", () => {
    expect(icsText("a\\b;c,d\ne\r\nf")).toBe("a\\\\b\\;c\\,d\\ne\\nf");
  });

  it("writes UTC instants from the resort clock (UTC+7)", () => {
    const text = stayCalendarFile(stay, stamp);
    expect(property(text, "DTSTART")).toBe("DTSTART:20270112T070000Z");
    expect(property(text, "DTEND")).toBe("DTEND:20270114T050000Z");
    expect(property(text, "DTSTAMP")).toBe("DTSTAMP:20261207T083015Z");
    expect(icsUtc(Date.UTC(2027, 0, 1, 23, 59, 59))).toBe("20270101T235959Z");
  });

  it("keeps a stable UID and the stay's sequence, so a newer download replaces the older copy", () => {
    const first = stayCalendarFile(stay, stamp);
    const later = stayCalendarFile({ ...stay, sequence: 4, checkOut: "2027-01-15" }, stamp + 60_000);
    expect(property(first, "UID")).toBe("UID:stay-0123456789abcdef0123456789abcdef@resort.example");
    expect(property(later, "UID")).toBe(property(first, "UID"));
    expect(property(first, "SEQUENCE")).toBe("SEQUENCE:3");
    expect(property(later, "SEQUENCE")).toBe("SEQUENCE:4");
    expect(property(stayCalendarFile({ ...stay, sequence: -2.5 }, stamp), "SEQUENCE")).toBe("SEQUENCE:0");
  });

  it("is one published event with CRLF lines and escaped fields", () => {
    const text = stayCalendarFile(stay, stamp);
    expect(text.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(text.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(property(text, "METHOD")).toBe("METHOD:PUBLISH");
    expect(property(text, "LOCATION")).toBe("LOCATION:Resort\\, 1 Beach Road\\, Koh Samui");
    expect(property(text, "DESCRIPTION")).toBe("DESCRIPTION:Check-in from 14:00\\; check-out by 12:00\\nReference: AB12");
    const bare = stayCalendarFile({ ...stay, location: undefined, description: undefined }, stamp);
    expect(property(bare, "LOCATION")).toBeUndefined();
    expect(property(bare, "DESCRIPTION")).toBeUndefined();
  });

  it("folds long lines at 75 octets without splitting a character", () => {
    const encoder = new TextEncoder();
    const thai = `SUMMARY:${"เข้าพักที่วิลล่า ".repeat(12)}`;
    const folded = foldIcsLine(thai);
    const lines = folded.split("\r\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    expect(lines.slice(1).every((line) => line.startsWith(" "))).toBe(true);
    expect(unfold(folded)).toBe(thai);
    expect(foldIcsLine("SHORT:line")).toBe("SHORT:line");

    const text = stayCalendarFile({ ...stay, summary: "เข้าพัก ".repeat(30) }, stamp);
    for (const line of text.split("\r\n")) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    expect(property(text, "SUMMARY")).toBe(`SUMMARY:${"เข้าพัก ".repeat(30)}`);
  });

  it("never carries a link", () => {
    expect(stayCalendarFile(stay, stamp)).not.toMatch(/https?:|\/trip\//);
  });
});
