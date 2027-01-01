import { resortDateTime } from "convex/shared/time";
import { describe, expect, it } from "vitest";
import { AT_A_TIME, fiveOf, hoursOf, offHours, pageOf, shareOf, timeAt, weekDays, weekFrom } from "@/lib/admin/in-hand/week";

const at = (date: string, time: string) => resortDateTime(date, time);
const span = (date: string, start: string, end: string) => ({ start: at(date, start), end: at(date, end) });
const [THU, FRI] = ["2026-11-12", "2026-11-13"];

describe("the seven days", () => {
  it("start today, and any other day lies in the week counted from today", () => {
    expect(weekFrom(THU, THU)).toBe(THU);
    expect(weekFrom("2026-11-18", THU)).toBe(THU);
    expect(weekFrom("2026-11-19", THU)).toBe("2026-11-19");
    expect(weekFrom("2026-11-11", THU)).toBe("2026-11-05");
    expect(weekDays("2026-11-28")).toEqual(["2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });
});

describe("the hours a week shows", () => {
  it("reach around everybody's working time and around work outside it, in whole hours", () => {
    expect(hoursOf([THU, FRI], [span(THU, "10:30", "18:00"), span(FRI, "12:00", "19:15")])).toEqual({ from: 600, to: 1200 });
    expect(hoursOf([THU], [span(THU, "10:00", "18:00"), span(THU, "08:45", "09:30")])).toEqual({ from: 480, to: 1080 });
  });
  it("don't follow a day that isn't shown, and have a size when nobody works", () => {
    expect(hoursOf([THU], [span(THU, "10:00", "18:00"), span(FRI, "06:00", "23:00")])).toEqual({ from: 600, to: 1080 });
    expect(hoursOf([THU], [])).toEqual({ from: 540, to: 1200 });
  });
  it("end at midnight for work that goes on into the next day", () => {
    const late = { start: at(THU, "22:00"), end: at(FRI, "01:00") };
    expect(hoursOf([THU], [late])).toEqual({ from: 1320, to: 1440 });
    expect(hoursOf([FRI], [late])).toEqual({ from: 0, to: 60 });
  });
});

describe("where something is in its day", () => {
  const hours = { from: 600, to: 1200 };
  it("is a share of the hours shown, cut at both ends, and nothing outside them", () => {
    expect(shareOf(span(THU, "11:00", "12:00"), THU, hours)).toEqual({ top: "10%", height: "10%" });
    expect(shareOf(span(THU, "09:00", "11:00"), THU, hours)).toEqual({ top: "0%", height: "10%" });
    expect(shareOf(span(THU, "08:00", "10:00"), THU, hours)).toBeNull();
    expect(shareOf(span(FRI, "11:00", "12:00"), THU, hours)).toBeNull();
  });
  it("gives a press the time it was on, and never one outside the day", () => {
    expect(timeAt(0.1, THU, hours)).toBe(at(THU, "11:00"));
    expect(timeAt(-1, THU, hours)).toBe(at(THU, "10:00"));
    expect(timeAt(2, THU, hours)).toBe(at(THU, "20:00"));
  });
  it("knows when somebody doesn't work: before, between and after their shifts, or all day", () => {
    expect(offHours([span(THU, "15:00", "18:00"), span(THU, "11:00", "13:00")], THU, hours)).toEqual([span(THU, "10:00", "11:00"), span(THU, "13:00", "15:00"), span(THU, "18:00", "20:00")]);
    expect(offHours([span(THU, "08:00", "21:00")], THU, hours)).toEqual([]);
    expect(offHours([span(FRI, "10:00", "20:00")], THU, hours)).toEqual([span(THU, "10:00", "20:00")]);
  });
});

describe("more therapists than a phone has room for", () => {
  const team = (count: number) => Array.from({ length: count }, (_, i) => `t${i}`);

  it("shows six as they are, and five of more", () => {
    expect(fiveOf(team(6), 3)).toEqual(team(6));
    expect(fiveOf(team(7), 0)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(fiveOf(team(7), 1)).toEqual(["t2", "t3", "t4", "t5", "t6"]);
    expect(fiveOf(team(7), 2)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  });

  it("reaches everybody by pressing on, in their usual order", () => {
    for (let count = 7; count <= 23; count++) {
      const ids = team(count), seen = new Set<string>();
      for (let page = 0; page < Math.ceil(count / AT_A_TIME); page++) {
        const shown = fiveOf(ids, page);
        expect(shown).toHaveLength(AT_A_TIME);
        expect(shown).toEqual(ids.filter((id) => shown.includes(id)));
        for (const id of shown) seen.add(id);
      }
      expect([...seen].sort()).toEqual([...ids].sort());
    }
  });

  it("has those who are held among them on every page", () => {
    const ids = team(13);
    for (let page = 0; page < 6; page++) for (const held of [["t0"], ["t12"], ["t0", "t5"], ["t12", "t1", "t3"]]) {
      const shown = fiveOf(ids, page, held);
      expect(shown).toHaveLength(AT_A_TIME);
      expect(shown).toEqual(expect.arrayContaining(held));
      expect(shown).toEqual(ids.filter((id) => shown.includes(id)));
    }
    // Somebody who was removed since doesn't break it.
    expect(fiveOf(ids, 0, ["gone"])).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  });

  it("opens on the page somebody is on", () => {
    const ids = team(13);
    for (const id of ids) expect(fiveOf(ids, pageOf(ids, id))).toContain(id);
    expect(pageOf(ids, "gone")).toBe(0);
    expect(pageOf(ids, undefined)).toBe(0);
  });
});
