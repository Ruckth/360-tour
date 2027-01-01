import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { DAY, schedule } from "convex/shared/notifications/rules";
import { messageRules, STAY_MESSAGES, timingRules, type NotificationConfig, type StayMessage } from "convex/shared/notifications/types";
import { count, reasonWords } from "./words";

export const SAMPLE_STAY_NIGHTS = 3;
/**
 * The sample stay's arrival day on the resort's clock (rules.ts). Far ahead: a message says nothing about what was over
 * when the owner switched it on or changed its time, and this stay has to come after both.
 */
const ARRIVAL = Date.UTC(2100, 2, 10), HOUR = DAY / 24;
/** Booked long before the earliest reminder. */
const STAY = { booked: ARRIVAL - 100 * DAY, start: ARRIVAL + 14 * HOUR, end: ARRIVAL + SAMPLE_STAY_NIGHTS * DAY + 11 * HOUR };

/** `day`: days since arrival day began. `label`: the whole of it in words. */
export type StayDot = { key: string; id: StayMessage; name: string; day: number; status: "sends" | "moved" | "skipped"; label: string };
export type StayWeek = { dots: StayDot[]; from: number; to: number };

function dayWords(day: number) {
  const whole = Math.floor(day);
  if (whole < 0) return `${count(-whole, "day")} before arrival`;
  if (whole > SAMPLE_STAY_NIGHTS) return `${count(whole - SAMPLE_STAY_NIGHTS, "day")} after check-out`;
  return whole === 0 ? "Arrival day" : whole === SAMPLE_STAY_NIGHTS ? "Check-out day" : `Day ${whole + 1} of the stay`;
}

/** Every switched-on message with a time of its own, at the moment the sending rules give it for the sample stay. */
export function stayWeek(config: NotificationConfig): StayWeek {
  const dots = schedule(messageRules(config, STAY_MESSAGES), STAY, timingRules(config)).flatMap(({ key, m, due, planned, note, by }): StayDot[] => {
    const at = due ?? planned;
    // A time that is still being typed isn't one yet.
    if (!m.on || !m.times || at === undefined || !Number.isFinite(at)) return [];
    const day = (at - ARRIVAL) / DAY, status = due === null ? "skipped" : note ? "moved" : "sends";
    const why = note === "other_goes" && by && by !== m.id ? `“${MESSAGE_NAMES[by]}” goes instead` : reasonWords(note);
    return [{
      key, id: m.id, name: MESSAGE_NAMES[m.id], day, status,
      label: `${MESSAGE_NAMES[m.id]}: ${dayWords(day)}, ${new Date(at).toISOString().slice(11, 16)}${why ? `. ${status === "skipped" ? "Doesn't go" : "Not at the time set"}: ${why}` : ""}`,
    }];
  }).sort((a, b) => a.day - b.day);
  return { dots, from: Math.min(-4, ...dots.map(({ day }) => day - 1)), to: Math.max(SAMPLE_STAY_NIGHTS + 2.5, ...dots.map(({ day }) => day + 1)) };
}
