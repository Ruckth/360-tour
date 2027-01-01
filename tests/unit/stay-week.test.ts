import { configFrom } from "convex/shared/notifications/types";
import { describe, expect, it } from "vitest";
import { stayWeek } from "@/components/admin/notifications/stay-week";

const base = () => configFrom(undefined, { preArrivalDaysBefore: 3, reviewDaysAfter: 2 });
const at = (n: number, clock: string) => [{ id: "first", n, unit: "day" as const, at: clock }];
const labels = (config: ReturnType<typeof base>) => stayWeek(config).dots.map(({ label }) => label);

describe("the week of a sample stay", () => {
  it("has each switched-on message with a time, when the sending rules send it", () => {
    expect(labels(base())).toEqual(["Before arrival: 3 days before arrival, 09:00", "Arrival day: Arrival day, 09:00", "Before check-out: Day 3 of the stay, 18:00", "After the stay: 2 days after check-out, 10:00"]);
    const config = base();
    config.messages.after = { ...config.messages.after, on: false };
    expect(labels(config)).toHaveLength(3);
  });

  it("says which message doesn't go because another does", () => {
    const config = base();
    config.messages.trip = { ...config.messages.trip, on: true, times: at(3, "09:00") };
    expect(stayWeek(config).dots.find(({ id }) => id === "trip")).toMatchObject({ status: "skipped", label: "Before they fly: 3 days before arrival, 09:00. Doesn't go: “Before arrival” goes instead" });
  });

  it("moves one that would come at night", () => {
    const config = base();
    config.quiet = { on: true, from: "21:00", to: "08:00" };
    config.messages.before = { ...config.messages.before, times: at(3, "23:00") };
    expect(stayWeek(config).dots[0]).toMatchObject({ status: "moved", label: "Before arrival: 3 days before arrival, 19:00. Not at the time set: moved to before the night" });
  });

  it("sends one switched on or changed today: the sample stay isn't over by then", () => {
    const config = base(), now = Date.now();
    for (const id of ["before", "after"] as const) config.messages[id] = { ...config.messages[id], onAt: now, times: config.messages[id].times?.map((time) => ({ ...time, setAt: now })) };
    expect(stayWeek(config).dots.map(({ status }) => status)).toEqual(["sends", "sends", "sends", "sends"]);
  });

  it("leaves out a time that is still being typed, and keeps every dot on the line", () => {
    const config = base();
    config.messages.before = { ...config.messages.before, times: at(Number.NaN, "09:00") };
    config.messages.after = { ...config.messages.after, times: at(30, "10:00") };
    const { dots, from, to } = stayWeek(config);
    expect(dots.map(({ id }) => id)).toEqual(["arrive", "leave", "after"]);
    expect(dots.every(({ day }) => day > from && day < to)).toBe(true);
  });
});
