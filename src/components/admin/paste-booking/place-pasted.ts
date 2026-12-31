import type { BookedThrough } from "convex/shared/bookedThrough";
import { formatMoney } from "@/shared/format";
import type { PastedBooking } from "@/lib/admin/pasted-booking";
import type { StayDates } from "@/lib/admin/pasted-dates";
import { stayRange } from "../admin-bookings-shared";
import { throughText } from "../booked-through/booked-through";

export type PastedField = "name" | "phone" | "email" | "guests" | "dates" | "total" | "through";
/** What the form has already; what somebody typed or chose is never written over. */
export type FormNow = {
  name: string; phone: string; email: string; guests: string; guestsTouched: boolean; dates: StayDates; through: BookedThrough | null;
  /** A price or a coupon is being typed. */
  priced: boolean; mayPrice: boolean; currency: string; maxGuests?: number;
};
export type Placed = {
  set: { name?: string; phone?: string; email?: string; guests?: number; dates?: StayDates; through?: BookedThrough; total?: number };
  /** Guesses: marked until somebody looks at them. */
  guesses: PastedField[];
  filled: string[];
  /** In the text, and not filled: with what the text says. */
  left: string[];
  /** Dates that can be read two ways, for a person to choose. */
  ways: StayDates[];
};

/** Which parts of a pasted booking go into the form, which of them are guesses, and what stays out of it. */
export function placePasted(found: PastedBooking, now: FormNow): Placed {
  const placed: Placed = { set: {}, guesses: [], filled: [], left: [], ways: [] };
  function put<K extends Exclude<PastedField, "dates">>(field: K, label: string, got: { value: NonNullable<Placed["set"][K]>; sure: boolean } | undefined, free: boolean, current: unknown, said: string) {
    if (!got || got.value === current) return;
    if (!free) {
      placed.left.push(`${label} “${said}”`);
      return;
    }
    placed.set[field] = got.value;
    placed.filled.push(label);
    if (!got.sure) placed.guesses.push(field);
  }
  put("name", "name", found.name, !now.name.trim(), now.name.trim(), found.name?.value ?? "");
  put("phone", "phone", found.phone, !now.phone.trim(), now.phone, found.phone?.value ?? "");
  const { dates } = found, chosen = now.dates.checkIn && now.dates.checkOut;
  if (dates && "choices" in dates && !chosen) placed.ways = dates.choices;
  else if (dates && "dates" in dates) {
    if (!chosen) {
      placed.set.dates = dates.dates;
      placed.filled.push("dates");
      if (!dates.sure) placed.guesses.push("dates");
    } else if (now.dates.checkIn !== dates.dates.checkIn || now.dates.checkOut !== dates.dates.checkOut) placed.left.push(`dates “${stayRange({ start: dates.dates.checkIn, end: dates.dates.checkOut })}”`);
  }
  const many = found.guests && now.maxGuests !== undefined && found.guests.value > now.maxGuests;
  put("guests", "guests", found.guests, !now.guestsTouched && !many, Number(now.guests), String(found.guests?.value ?? ""));
  put("email", "email", found.email, !now.email.trim(), now.email.trim(), found.email?.value ?? "");
  put("through", "booked through", found.through, now.through === null, now.through, throughText(found.through?.value));
  const total = found.total && { value: found.total.value.amount, sure: found.total.sure };
  put("total", "total", total, now.mayPrice && !now.priced && found.total?.value.currency === now.currency, undefined, found.total ? formatMoney(found.total.value.amount, found.total.value.currency) : "");
  return placed;
}

/** "name, dates and guests" */
export const listed = (parts: readonly string[]) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
