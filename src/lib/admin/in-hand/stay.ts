import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { HeardFrom } from "convex/shared/heardFrom";
import { stayAddOnMaxForProperty, stayAddOnQuantity } from "convex/shared/stayAddOns";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { parseAmount } from "@/components/admin/admin-bookings-shared";
import { agreedTotal, type Agreed } from "@/components/admin/booked-through/AgreedPrice";
import { agreedWith, throughArgs, type Through } from "@/components/admin/booked-through/booked-through";
import type { NewBookingPrefill } from "@/components/admin/NewBookingDialog";
import { guestName } from "./calendar";
import { asNew, type HandGuest } from "./hold";
import { stayPrice, type HandVilla, type StayPlace } from "./villas";

/*
 * A stay in the hand: chosen and typed, and not saved yet. Changing it books nothing; the calendar shows where it fits.
 */

export type StayExtra = FunctionReturnType<typeof api.bookings.stayAddOns.listStayAddOns>["items"][number];
type ExtraId = Id<"stayAddOns">;

export type HandStay = {
  guest: HandGuest | null;
  /** Typed to find the guest, and not chosen yet. */
  search: string;
  nights: number; adults: number; children: number;
  /** The one villa and the one day they asked for. */
  villaId?: Id<"properties">; arrival?: string;
  extras: readonly ExtraId[];
  /** Another price than the villa's own, and why. */
  agreed: Agreed; reason: string;
  /** Not confirmed: its nights are kept until the time to pay by from Settings. */
  held: boolean;
  through: Through; heardFrom: HeardFrom | null;
  notes: string;
  /** Whether the guest gets a confirmation. */
  tell: boolean;
};

export const newStay = (more: Partial<HandStay> = {}): HandStay => ({
  guest: null, search: "", nights: 1, adults: 2, children: 0, extras: [], agreed: { text: "", per: "stay" }, reason: "", held: false,
  through: { through: null, agent: "" }, heardFrom: null, notes: "", tell: true, ...more,
});

/** Everything needed to give a stay back into the hand after Undo, or after the bar was closed by mistake. */
export type StaySnapshot = { stay: HandStay; at: { from: string; villaId?: Id<"properties"> } | null };

export const guestsOf = ({ adults, children }: Pick<HandStay, "adults" | "children">) => adults + children;
const count = (many: number, one: string, more: string) => `${many} ${many === 1 ? one : more}`;
/** "2 guests"; "2 adults, 1 child" once there are children. */
export const guestsWords = ({ adults, children }: Pick<HandStay, "adults" | "children">) =>
  children ? `${count(adults, "adult", "adults")}, ${count(children, "child", "children")}` : count(adults, "guest", "guests");

/** An agent's price needs no reason of its own. */
const agreedReason = ({ through, reason }: Pick<HandStay, "through" | "reason">) => reason.trim() || agreedWith(through);

/** What the agreed price still lacks: first the price, then why. */
export function agreedMissing(stay: HandStay): "price" | "reason" | null {
  const typed = stay.agreed.text.trim();
  if (typed ? parseAmount(typed) === null : stay.reason.trim() !== "") return "price";
  return typed && !agreedReason(stay) ? "reason" : null;
}
/** What the whole stay costs with the agreed price; null without a usable one. */
export const agreedPrice = (stay: HandStay) => stay.agreed.text.trim() ? agreedTotal(stay.agreed, stay.nights) : null;

/** How many of an extra this stay needs, as Checkout counts them, and what they cost; null where the villa has none of it. */
export function extraFor(extra: StayExtra, stay: { guests: number; nights: number }, villaId?: string): { qty: number; count: string | null; price: number } | null {
  const max = stayAddOnMaxForProperty(extra, villaId), needed = stayAddOnQuantity(extra.chargeUnit, stay);
  if (max === 0) return null;
  const qty = max === null ? needed.qty : Math.min(max, needed.qty);
  return { qty, count: qty === needed.qty ? needed.count : null, price: qty * extra.price };
}
const extraRows = (extras: readonly StayExtra[], stay: { guests: number; nights: number }, villaId?: string) =>
  extras.flatMap((extra) => { const needed = extraFor(extra, stay, villaId); return needed ? [{ extra, ...needed }] : []; });
export const extrasOf = (stay: HandStay, extras: readonly StayExtra[], villaId?: string) =>
  extraRows(extras.filter((extra) => stay.extras.includes(extra._id)), { guests: guestsOf(stay), nights: stay.nights }, villaId);

/** What a stay brings from the bar into the form with every field. Its fields there are filled; the rest is sent as it is. */
export type FromHand = {
  guests: number; agreed: Agreed; reason: string; untilPaid: boolean; tell: boolean;
  notes: string; extras: readonly StayExtra[];
  /** Who was found: the form starts with them picked, and reads their phone and email itself. */
  found?: { name: string; customerId?: Id<"customers">; bookingId?: Id<"bookings"> };
};
/** What the form sends of it: the extras counted for the nights and guests that are there now. */
export function handArgs({ notes, extras }: FromHand, now: { guests: number; nights: number; villaId?: string }) {
  const chosen = extraRows(extras, now, now.villaId);
  return { ...(chosen.length ? { extras: chosen.map(({ extra, qty }) => ({ stayAddOnId: extra._id, qty })) } : {}), ...(notes ? { notes } : {}) };
}
/** "Breakfast × 6, Late check-out": what comes along, in words. */
export const extraWords = (extras: readonly StayExtra[], stay: { guests: number; nights: number; villaId?: string }) =>
  extraRows(extras, stay, stay.villaId).map(({ extra, qty }) => qty > 1 ? `${extra.name} × ${qty}` : extra.name).join(", ");

/** "2 adults, 1 child" first: the booking itself keeps one number. */
const notesOf = (stay: HandStay) => [stay.children ? guestsWords(stay) : "", stay.notes.trim()].filter(Boolean).join(". ");

/** The guest who was found, by their profile or their stay here; nothing for one who was typed. */
function foundIn<Out extends object>(guest: HandGuest | null, out: (customerId: Id<"customers"> | undefined, bookingId: Id<"bookings"> | undefined) => Out): Out | object {
  const customerId = guest && "customerId" in guest ? guest.customerId ?? undefined : undefined, bookingId = guest?.kind === "stay" ? guest.bookingId : undefined;
  return customerId || bookingId ? out(customerId, bookingId) : {};
}

export type StayArgs = Omit<FunctionArgs<typeof api.bookings.commands.createBooking.createBooking>, "idempotencyKey" | "undo">;

/** What Save sends: exactly the nights and the price that are on screen. The server refuses it if either changed. */
export function stayArgs(stay: HandStay, place: Pick<StayPlace, "from" | "to">, villa: HandVilla, extras: readonly StayExtra[]): StayArgs {
  const { guest } = stay, typed = guest?.kind === "new" ? guest : null, agreed = agreedPrice(stay), notes = notesOf(stay), { from: total, currency } = stayPrice(villa, stay.nights);
  const chosen = extrasOf(stay, extras, villa._id);
  return {
    propertySlug: villa.slug, checkIn: place.from, checkOut: place.to, guests: guestsOf(stay),
    guestName: guestName(guest).trim(), guestPhone: typed?.phone.trim() ?? "", guestEmail: typed?.email.trim() || undefined,
    ...(typed?.language ? { guestLocale: typed.language } : {}),
    // Who was found brings their own phone, email and language.
    ...foundIn(guest, (customerId, bookingId) => ({ found: true, ...(customerId ? { customerId } : {}), ...(bookingId ? { sameGuestAs: bookingId } : {}) })),
    confirmed: !stay.held, ...(stay.held ? { holdUntilPaid: true } : {}), notifyGuest: stay.tell,
    ...(agreed === null ? { expectedPrice: { total, currency } } : { priceOverride: { total: agreed, reason: agreedReason(stay) } }),
    ...(chosen.length ? { extras: chosen.map(({ extra, qty }) => ({ stayAddOnId: extra._id, qty })) } : {}),
    ...(notes ? { notes } : {}), ...(stay.heardFrom ? { heardFrom: stay.heardFrom } : {}), ...throughArgs(stay.through),
  };
}

/**
 * The same in the form with every field: nothing chosen or typed in the bar is asked again there. `picked`: somebody
 * chose these nights; the soonest ones, which the bar only proposes, give way to those of a pasted booking.
 */
export function forStayForm(stay: HandStay, place: StayPlace | null, extras: readonly StayExtra[], { picked = true, paste = false } = {}): NewBookingPrefill {
  const guest = stay.guest ?? (stay.search.trim() ? asNew(stay.search.trim()) : null), typed = guest?.kind === "new" ? guest : null;
  const at = paste && !picked ? null : place;
  return {
    propertyId: at?.villaId ?? stay.villaId, ...(at ? { checkIn: at.from, checkOut: at.to } : {}), ...(at && !picked ? { proposed: true } : {}), ...(paste ? { paste: true } : {}),
    guestName: guest && guest.kind !== "new" ? guestName(guest) : typed?.name ?? "", guestPhone: typed?.phone, guestEmail: typed?.email, guestLocale: typed?.language,
    heardFrom: stay.heardFrom ?? undefined, bookedThrough: stay.through.through ?? undefined, agentName: stay.through.agent || undefined,
    held: {
      guests: guestsOf(stay), agreed: stay.agreed, reason: stay.reason, untilPaid: stay.held, tell: stay.tell, notes: notesOf(stay), extras: extras.filter((extra) => stay.extras.includes(extra._id)),
      ...foundIn(guest, (customerId, bookingId) => ({ found: { name: guestName(guest).trim(), ...(customerId ? { customerId } : {}), ...(bookingId ? { bookingId } : {}) } })),
    },
  };
}

/** Whether something was chosen or typed that closing would lose: only a guest counts, as for a massage. */
export const typedStay = (stay: HandStay) => stay.guest !== null || stay.search.trim() !== "" || stay.notes.trim() !== "" || stay.agreed.text.trim() !== "";
