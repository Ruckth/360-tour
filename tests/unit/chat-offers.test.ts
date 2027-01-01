// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { beforeEach, expect, test, vi } from "vitest";
import { keepOffer, readOffer } from "@/components/admin/chat-offers";

const HOUR = 3_600_000, NOW = Date.parse("2026-11-12T10:00:00+07:00"), KEY = "admin.chat.freeTimes";
const offer = (...starts: number[]) => ({ serviceId: "thai" as Id<"services">, durationMin: 60, people: 2, from: "2026-11-12", starts });
beforeEach(() => window.localStorage.clear());

test("the last times sent in a chat are there until the last of them is over", () => {
  keepOffer("a", offer(NOW + HOUR), NOW);
  keepOffer("a", offer(NOW + 2 * HOUR, NOW + 5 * HOUR), NOW);
  expect(readOffer("a", NOW)).toEqual(offer(NOW + 2 * HOUR, NOW + 5 * HOUR));
  expect(readOffer("a", NOW + 3 * HOUR)).toEqual(offer(NOW + 2 * HOUR, NOW + 5 * HOUR));
  expect([readOffer("a", NOW + 5 * HOUR), readOffer("b", NOW)]).toEqual([undefined, undefined]);
});

test("fifty chats at most, the newest; those that are over go first", () => {
  keepOffer("over", offer(NOW + HOUR), NOW);
  for (let i = 0; i < 60; i++) keepOffer(`c${i}`, offer(NOW + 9 * HOUR), NOW + 2 * HOUR);
  const kept = Object.keys(JSON.parse(window.localStorage.getItem(KEY)!) as object);
  expect([kept.length, kept[0], kept.at(-1)]).toEqual([50, "c10", "c59"]);
});

test("something else in its place, or no storage at all, is no offer and no error", () => {
  for (const text of ["", "no json", "null", "[1]", '{"a":null}', '{"a":{"serviceId":1}}', '{"a":{"serviceId":"x","starts":"soon"}}']) {
    window.localStorage.setItem(KEY, text);
    expect(readOffer("a", NOW), text).toBeUndefined();
  }
  keepOffer("a", offer(NOW + HOUR), NOW);
  expect(readOffer("a", NOW)).toBeDefined();
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect(() => keepOffer("b", offer(NOW + HOUR), NOW)).not.toThrow();
  full.mockRestore();
});
