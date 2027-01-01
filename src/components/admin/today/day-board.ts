import type { api } from "convex/_generated/api";
import { DAY_MS, resortTime24 } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import { appointmentGuestLabel } from "@/lib/staff-bookings";
import type { todayGroups } from "../TodayStrip";

export type Groups = ReturnType<typeof todayGroups>;
export type Stay = Groups["arriving"][number];
export type Appointment = FunctionReturnType<typeof api.services.admin.listSchedule>["appointments"][number];
export type Villa = { _id: string; name: string; status: string };

/** `here`: in the villa before and after today; `missing`: should have arrived on an earlier day and nobody checked them in. */
export type Phase = "leaving" | "here" | "arriving" | "missing";
export type VillaLane = { id: string; name: string; stays: { stay: Stay; phase: Phase }[] };

const ORDER: Phase[] = ["leaving", "missing", "here", "arriving"];

/**
 * One line per villa with somebody on today's lists, each stay once: the same groups as the lists below and Hotel, so a
 * count beside it and the bars in it are the same guests. `quiet`: the villas in use with nobody on any of the lists.
 */
export function villaLanes(groups: Groups, villas: readonly Villa[]): { lanes: VillaLane[]; quiet: Villa[] } {
  const phases = new Map<Stay, Phase>();
  // In house and owing overlap the others, so they only add who isn't there yet.
  for (const [phase, stays] of [["leaving", groups.leaving], ["arriving", groups.arriving], ["missing", groups.notArrived], ["here", groups.inHouse], ["here", groups.balanceDue]] as const) {
    for (const stay of stays) if (!phases.has(stay)) phases.set(stay, phase);
  }
  const lanes = new Map<string, VillaLane>(villas.map(({ _id, name }) => [_id, { id: _id, name, stays: [] }]));
  for (const [stay, phase] of phases) {
    const lane = lanes.get(stay.propertyId) ?? { id: stay.propertyId, name: "Villa", stays: [] };
    lanes.set(lane.id, lane);
    lane.stays.push({ stay, phase });
  }
  for (const lane of lanes.values()) lane.stays.sort((a, b) => ORDER.indexOf(a.phase) - ORDER.indexOf(b.phase));
  return {
    lanes: [...lanes.values()].filter((lane) => lane.stays.length),
    quiet: villas.filter((villa) => villa.status === "active" && !lanes.get(villa._id)!.stays.length),
  };
}

/** `start` and `end` of the massage, `until` its room is ready again, `room` the next one on its line begins: minutes of the day. */
export type Massage = { appointment: Appointment; who: string; start: number; end: number; until: number; room: number; row: number };
export type TherapistLane = { id: string; name: string; massages: Massage[]; rows: number };
export type SpaDay = {
  /** The hours drawn, in minutes of the day. */
  from: number;
  to: number;
  now: number;
  lanes: TherapistLane[];
};

/** Drawn at least; an earlier or later massage, or the time it is now, makes it longer. */
const HOURS = { from: 9 * 60, to: 19 * 60 };
/** As on the calendar: before this nobody works, so the time now alone draws no longer night. */
const FIRST_HOUR = 6 * 60;
const MINUTE = 60_000;
const hourBelow = (minute: number) => Math.floor(minute / 60) * 60;
const hourAbove = (minute: number) => Math.ceil(minute / 60) * 60;

/** One line per therapist with a massage today, to scale. Cancelled ones and no-shows leave the time empty. */
export function spaDay(appointments: readonly Appointment[], dayStart: number, now: number): SpaDay {
  const minute = (at: number) => (at - dayStart) / MINUTE;
  // One that began last night shows until it ends.
  const today = appointments.filter((one) => one.status !== "cancelled" && one.status !== "no_show" && one.start < dayStart + DAY_MS && (one.start >= dayStart || one.end > Math.max(dayStart, now)));
  const clock = Math.min(24 * 60, Math.max(0, minute(now)));
  const ends = today.map((one) => minute(one.end));
  const from = hourBelow(Math.min(HOURS.from, ...today.map((one) => Math.max(0, minute(one.start))), ...(clock >= FIRST_HOUR ? [clock] : [])));
  const to = Math.min(24 * 60, hourAbove(Math.max(HOURS.to, clock, ...ends)));
  const lanes = new Map<string, TherapistLane>();
  for (const appointment of [...today].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const lane = lanes.get(appointment.staffId) ?? { id: appointment.staffId, name: appointment.staffNameSnapshot, massages: [], rows: 0 };
    lanes.set(lane.id, lane);
    const start = Math.max(from, minute(appointment.start)), end = Math.min(to, Math.max(start, minute(appointment.end)));
    // Two at the same time stand under each other: neither hides the other.
    const ahead = lane.massages.filter((one) => one.end > start), row = [...Array(lane.rows + 1).keys()].find((free) => !ahead.some((one) => one.row === free))!;
    const before = lane.massages.findLast((one) => one.row === row);
    if (before) before.room = start;
    lane.rows = Math.max(lane.rows, row + 1);
    lane.massages.push({ appointment, who: appointmentGuestLabel(appointment), start, end, until: Math.min(to, Math.max(end, minute(appointment.blockedUntil ?? appointment.end))), room: to, row });
  }
  return { from, to, now: clock, lanes: [...lanes.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The full hours drawn: each a place on a therapist's line. */
export const hoursOf = ({ from, to }: Pick<SpaDay, "from" | "to">) => Array.from({ length: (to - from) / 60 }, (_, index) => from + index * 60);
/** "09:00", and "24:00" for the end of the day. */
export const clockOf = (minute: number, dayStart: number) => minute === 24 * 60 ? "24:00" : resortTime24(dayStart + minute * MINUTE);
