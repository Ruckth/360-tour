import { DAY_MS, RESORT_TIME_ZONE, resortMidnight, resortTodayIso } from 'convex/shared/time';
import { readRefusalMessage } from 'convex/shared/refuse';
import { timeOffInput } from 'convex/shared/timeOff';
export { DAY_MS, resortTodayIso as resortIsoDate, resortMidnight, resortTime24, resortDateTime } from 'convex/shared/time';
export { timeOffRange, timeOffRangeProblem, pickSlot, timeOffInput, type TimeOffInput } from 'convex/shared/timeOff';
/** Presentation zone; business arithmetic lives in shared/time. */
export const RESORT_ZONE = RESORT_TIME_ZONE;
import { ConvexError } from "convex/values";
import { useEffect, useState } from "react";
import type { Doc } from "convex/_generated/dataModel";
import { STATUS_LABELS } from "@/components/admin/labels";
import { CALENDAR_TONE_COLORS, STATUS_TONES, statusMeta } from "@/components/admin/status-tones";
import { staffDate, staffTime } from "@/lib/staff-time";

// Shown dates and times come from staff-time.ts (staffDate, staffTime, staffDateTime).
/** Shown under every schedule confirmation. */
export const RESORT_ZONE_LABEL = "All times: Bangkok";

/** "Mon 28 Sep (all day)", "Mon 28 Sep – Wed 30 Sep" or "Mon 28 Sep, 09:00 – 12:00". */
export function formatTimeOff(range: { start: number; end: number }) {
  const input = timeOffInput(range);
  const day = (iso: string) => staffDate(resortMidnight(iso), { weekday: true });
  if (!input.startTime && !input.endTime) {
    return input.from === input.to ? `${day(input.from)} (all day)` : `${day(input.from)} – ${day(input.to)}`;
  }
  const start = `${day(input.from)}, ${staffTime(range.start)}`;
  const end = input.to === input.from ? staffTime(range.end) : `${day(input.to)}, ${staffTime(range.end)}`;
  return `${start} – ${end}`;
}

export type AppointmentStatus = Doc<"appointments">["status"];
export type PaymentStatus = Doc<"appointments">["paymentStatus"];

/** Keep anonymous appointments distinct without storing a placeholder as the guest's name. */
export function appointmentGuestLabel(appointment: Pick<Doc<"appointments">, "guestName" | "confirmationCode">) {
  return appointment.guestName.trim() || `Unnamed guest · ${appointment.confirmationCode}`;
}

const { unpaid, paid, refunded } = STATUS_LABELS.payment;
export const PAYMENT_LABELS: Record<PaymentStatus, string> = { unpaid, paid, refunded };

/** What the staff calendar shows for an appointment; labels and tones come from `labels.ts` / `status-tones.ts`. */
export type AppointmentDisplayStatus = AppointmentStatus | "unpaid";

/** Legend order. */
export const APPOINTMENT_STATUSES: AppointmentDisplayStatus[] = [
  "booked",
  "arrived",
  "in_service",
  "completed",
  "unpaid",
  "no_show",
  "cancelled",
];

/** Label and tone, for `<StatusBadge {...appointmentStatus(key)} />`. */
export const appointmentStatus = (key: AppointmentDisplayStatus) => statusMeta("appointment", key);

/** Calendar chip colour, the same hue as the badge. */
export const appointmentStatusColor = (key: AppointmentDisplayStatus) => CALENDAR_TONE_COLORS[STATUS_TONES.appointment[key]];

/** Completed but unpaid needs the desk's attention, so it gets its own chip. */
export function displayStatus(
  appointment: Pick<Doc<"appointments">, "status" | "paymentStatus">,
): AppointmentDisplayStatus {
  return appointment.status === "completed" && appointment.paymentStatus === "unpaid" ? "unpaid" : appointment.status;
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export function initials(name: string) {
  // Only words that start with a letter, so tags like "[AI-EVAL]" or "(VIP)" are skipped.
  return name
    .split(/\s+/)
    .filter((part) => /^\p{L}/u.test(part))
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

/**
 * The sentence to show for a failed Convex call. Refusals (`refuse()` / `ConvexError`) carry it in
 * `data` in every environment. Production redacts other server errors to "Server Error", so those
 * show `fallback`; development's "Uncaught Error: …" text is only a last resort for older errors.
 */
export function errorText(err: unknown, fallback: string) {
  const refusal = readRefusalMessage(err);
  if (refusal) return refusal;
  if (err instanceof ConvexError || !(err instanceof Error)) return fallback;
  const development = err.message.match(/Uncaught Error: (.+?)(?:\n|$)/)?.[1];
  if (development) return development;
  return !err.message || /^\[CONVEX |Server Error/.test(err.message) ? fallback : err.message;
}

/** Current time for render logic, refreshed every minute (Date.now() in render is impure). */
export function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Advances the desk day at Bangkok midnight (or earlier by advanceMs), including on tab resume. */
export function useResortBusinessDate(advanceMs = 0) {
  const [day, setDay] = useState(() => resortTodayIso(Date.now() + advanceMs));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      clearTimeout(timer);
      const now = Date.now() + advanceMs;
      const next = resortTodayIso(now);
      setDay(next);
      timer = setTimeout(update, resortMidnight(next) + DAY_MS - now);
    }
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [advanceMs]);
  return day;
}

export function isOpenAppointmentStartingIn(
  appointment: { start: number; status: string },
  from: number,
  to: number,
) {
  return appointment.start >= from && appointment.start < to &&
    (appointment.status === "booked" || appointment.status === "arrived" || appointment.status === "in_service");
}
