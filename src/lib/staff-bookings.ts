import { useEffect, useState } from "react";
import type { Doc } from "convex/_generated/dataModel";
import { STATUS_LABELS } from "@/components/admin/labels";
import { CALENDAR_TONE_COLORS, STATUS_TONES, statusMeta } from "@/components/admin/status-tones";

// Shown dates and times come from @/shared/format/dates (staffDate, staffTime, staffDateTime).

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

/** Current time for render logic, refreshed every minute (Date.now() in render is impure). */
export function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function isOpenAppointmentStartingIn(
  appointment: { start: number; status: string },
  from: number,
  to: number,
) {
  return appointment.start >= from && appointment.start < to &&
    (appointment.status === "booked" || appointment.status === "arrived" || appointment.status === "in_service");
}
