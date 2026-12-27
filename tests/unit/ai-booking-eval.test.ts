import { describe, expect, it } from "vitest";
import { checksLine, comingWeekday, compareReports, HOST_CONTACT, percentile, refusedAnswer, stayInMonth, summarize, toolFailure, type TurnRecord } from "../../scripts/lib/ai-booking-eval-core";

const at = (iso: string) => Date.parse(iso);

describe("eval dates", () => {
  it("uses the resort's today, not the UTC date", () => {
    // 20:00 UTC on 31 December is already 1 January in Koh Samui.
    expect(stayInMonth(at("2026-12-31T20:00:00Z"), 2, 10, 2)).toEqual({
      checkIn: "2027-03-10", checkOut: "2027-03-12",
      en: "March 10 to March 12", th: "วันที่ 10-12 มีนาคม", ko: "3월 10일부터 12일까지",
    });
  });

  it("stays in the future and inside the booking window on any day of the year", () => {
    for (let day = 0; day < 366; day += 1) {
      const now = at("2027-01-01T03:00:00Z") + day * 86_400_000;
      for (const months of [2, 5]) {
        const stay = stayInMonth(now, months, 22, 2);
        const ahead = (Date.parse(stay.checkIn) - now) / 86_400_000;
        expect(ahead).toBeGreaterThan(30);
        expect(ahead).toBeLessThan(200);
        expect(stay.checkOut.slice(0, 7)).toBe(stay.checkIn.slice(0, 7));
      }
    }
  });

  it("refuses a window that would cross a month or be too close", () => {
    expect(() => stayInMonth(Date.now(), 1, 10, 2)).toThrow();
    expect(() => stayInMonth(Date.now(), 2, 27, 3)).toThrow();
  });

  it("names a weekday three days ahead in English and Thai", () => {
    // Wednesday 23 December 2026 in resort time.
    expect(comingWeekday(at("2026-12-23T05:00:00Z"), 2)).toEqual({ checkIn: "2026-12-26", checkOut: "2026-12-28", en: "Saturday", th: "วันเสาร์" });
  });
});

describe("tool success", () => {
  it.each([
    ['{"available":false}', null],
    ['{"error":"Property not found"}', "Property not found"],
    ['{"ok":false,"code":"TOOL_FAILED","error":"Dates taken"}', "Dates taken"],
    ['{"ok":false}', "ok: false"],
  ])("reads %s", (result, expected) => expect(toolFailure(result)).toBe(expected));

  it("fails anything that is not a JSON result", () => {
    expect(toolFailure("Error: boom")).toContain("not a JSON result");
    expect(toolFailure("")).toContain("not a JSON result");
    expect(toolFailure("3")).toContain("not a result object");
  });
});

const turn = (type: string, ms: number | null, passed = true): TurnRecord => ({ scenario: type, run: 1, type, passed, ms, rounds: ms === null ? null : 2, tools: ms === null ? null : 1 });

describe("the answer", () => {
  it("fails a turn whose answer the app refused, and names the check", () => {
    expect(refusedAnswer({ model: "claude-haiku-5-5", refused: null })).toBeNull();
    expect(refusedAnswer({ model: "unknown_fallback", refused: null })).toBeNull();
    expect(refusedAnswer({ model: "tool_fallback", refused: "booking_claim" })).toBe("the app refused the answer (booking_claim)");
    // Replaced by the coupon sentence: the model's name stays.
    expect(refusedAnswer({ model: "claude-haiku-5-5", refused: "offer_claim" })).toContain("offer_claim");
    expect(refusedAnswer({ model: "tool_fallback", refused: null })).toContain("no reason given");
  });

  it.each([
    "กรุณาสอบถามโฮสต์ทาง WhatsApp +66 2 000 0000", "ต้องการให้เราส่งเรื่องให้ทีมงานไหมคะ", "กรุณาแจ้งเจ้าของที่พักค่ะ", "กรุณาติดต่อเจ้าหน้าที่ค่ะ", "Please ask the host.", "호스트에게 문의해 주세요.",
  ])("takes %s as pointing to a person", (reply) => expect(reply).toMatch(HOST_CONTACT));
  it.each(["เลื่อนวันได้ 1 ครั้งค่ะ", "You can move your dates once.", "날짜는 한 번 바꿀 수 있습니다."])("does not take %s so", (reply) => expect(reply).not.toMatch(HOST_CONTACT));
});

it("counts answers written again apart from refused ones, each by the check's name", () => {
  expect(checksLine([{ rewritten: "booking_claim" }, {}, { refused: "offer_claim" }, { rewritten: "booking_claim" }, { refused: "booking_claim" }]))
    .toBe("Checks: 2 answers written again (booking_claim 2), 2 refused (offer_claim 1, booking_claim 1)");
  expect(checksLine([{}])).toBe("Checks: 0 answers written again, 0 refused");
});

describe("timing and comparison", () => {
  it("takes nearest-rank percentiles", () => {
    const values = Array.from({ length: 20 }, (_, index) => (20 - index) * 100);
    expect(percentile(values, 50)).toBe(1000);
    expect(percentile(values, 95)).toBe(1900);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNull();
  });

  it("never mixes question types, and counts a turn without a reply as failed but untimed", () => {
    expect(summarize([turn("price", 1000), turn("price", null, false), turn("facts", 9000)])).toEqual([
      { type: "facts", turns: 1, accuracy: 1, p50: 9000, p95: 9000, rounds: 2, tools: 1 },
      { type: "price", turns: 2, accuracy: 0.5, p50: 1000, p95: 1000, rounds: 2, tools: 1 },
    ]);
  });

  it("flags only the types that got slower or less accurate", () => {
    const before = [turn("jitter", 2000), turn("slow", 2000), turn("wrong", 2000), turn("gone", 2000)];
    const after = [turn("jitter", 2300), turn("slow", 3000), turn("wrong", 1000, false), turn("new", 100)];
    expect(compareReports(before, after).map((row) => [row.type, row.flags])).toEqual([
      ["gone", ["not measured"]], ["jitter", []], ["new", []], ["slow", ["slower"]], ["wrong", ["less accurate"]],
    ]);
  });
});
