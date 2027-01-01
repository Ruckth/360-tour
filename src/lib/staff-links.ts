import { isCalendarDate } from "convex/shared/dates";
import { withSearch, type AppHref } from "@/platform/href";

/**
 * Deep links into the Spa calendar and roster. Both pages read these once on arrival; every value is
 * validated here and the destination still applies its own authorization (listSchedule/getWeek).
 */
/**
 * `bookAt` ("10:15", with `date`): opens the calendar with a new booking in the hand, at that time. `cover` (with `date`): with the
 * list of who needs somebody else from that day on ("all"), or that one booking on its way to another place. `asked` (with
 * `bookAt`): what a guest agreed to in a chat. `customerId`: with a new booking for that customer in the hand.
 */
export type StaffCalendarLink = { date?: string; staffId?: string; appointmentId?: string; openOnly?: true; bookAt?: string; cover?: string; asked?: AskedInChat; customerId?: string };
export type AskedInChat = { serviceId: string; minutes: number; people: number; chat: string };
export type StaffRosterLink = { date?: string; staffId?: string };

const ID = /^[\w-]{1,64}$/;
const validDate = (value: string | null) => (value && isCalendarDate(value) ? value : undefined);
const validId = (value: string | null) => (value && ID.test(value) ? value : undefined);
const validTime = (value: string | null) => (value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : undefined);

function withParams(path: AppHref, params: Record<string, string | undefined>): AppHref {
  return withSearch(path, new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1]))));
}

export function staffCalendarHref(link: StaffCalendarLink = {}) {
  const book = link.date ? link.bookAt : undefined;
  return withParams("/admin/staff/calendar", { date: link.date, staff: link.staffId, appointment: link.appointmentId, scope: link.date && link.openOnly ? "open" : undefined, at: book, new: book || link.customerId ? "1" : undefined, customer: link.customerId, cover: link.date && link.cover,
    ...(book && link.asked ? { service: link.asked.serviceId, minutes: String(link.asked.minutes), people: String(link.asked.people), chat: link.asked.chat } : {}) });
}

export function parseStaffCalendarLink(params: URLSearchParams): StaffCalendarLink {
  const date = validDate(params.get("date"));
  const bookAt = date && validTime(params.get("at"));
  const cover = date && validId(params.get("cover")), customerId = validId(params.get("customer"));
  const serviceId = bookAt && validId(params.get("service")), chat = validId(params.get("chat")), [minutes, people] = ["minutes", "people"].map((name) => Number(params.get(name)));
  return { date, staffId: validId(params.get("staff")), appointmentId: validId(params.get("appointment")), ...(date && params.get("scope") === "open" ? { openOnly: true } : {}), ...(bookAt ? { bookAt } : {}), ...(cover ? { cover } : {}), ...(customerId ? { customerId } : {}), ...(serviceId && chat && Number.isInteger(minutes) && minutes > 0 && Number.isInteger(people) && people > 0 ? { asked: { serviceId, minutes, people, chat } } : {}) };
}

/** `date` is any day of the week to open; the roster opens that week (and that day on phones). */
export function staffRosterHref(link: StaffRosterLink = {}) {
  return withParams("/admin/staff/roster", { date: link.date, staff: link.staffId });
}

export function parseStaffRosterLink(params: URLSearchParams): StaffRosterLink {
  return { date: validDate(params.get("date")), staffId: validId(params.get("staff")) };
}
