// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetGuest, GUEST_MEMORY_KEY, GUEST_MEMORY_RETENTION_MS, recallGuest, rememberGuest } from "@/lib/booking/guest-memory";
import { REMEMBER_ME_DAYS } from "convex/shared/guestPolicy";

const mia = { name: "Mia Chen", email: "mia@example.com", phone: "+66 81 234 5678" };
const now = Date.parse("2026-12-07T03:00:00Z");

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("guest memory", () => {
  it("keeps details for the shared REMEMBER_ME_DAYS (90, owner decision) that the notice and privacy page state", () => {
    expect(REMEMBER_ME_DAYS).toBe(90);
    expect(GUEST_MEMORY_RETENTION_MS).toBe(REMEMBER_ME_DAYS * 86_400_000);
    rememberGuest(mia, now);
    expect(recallGuest(now + 89 * 86_400_000)).toEqual(mia);
    expect(recallGuest(now + 90 * 86_400_000)).toBeNull();
  });

  it("keeps only the contact fields and recalls them within the retention", () => {
    expect(rememberGuest({ ...mia, accessToken: "secret", card: "4242" } as typeof mia, now)).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(GUEST_MEMORY_KEY)!)).toEqual({ ...mia, savedAt: now });
    expect(recallGuest(now + GUEST_MEMORY_RETENTION_MS - 1)).toEqual(mia);
  });

  it("drops details at the fixed retention and on Forget me", () => {
    rememberGuest(mia, now);
    expect(recallGuest(now + GUEST_MEMORY_RETENTION_MS)).toBeNull();
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
    rememberGuest(mia, now);
    forgetGuest();
    expect(recallGuest(now)).toBeNull();
  });

  it("discards tampered, future-dated or oversized values", () => {
    for (const value of ["not json", JSON.stringify({ ...mia, savedAt: now + 1 }), JSON.stringify({ ...mia, name: "x".repeat(121), savedAt: now }), JSON.stringify({ name: 1, savedAt: now })]) {
      window.localStorage.setItem(GUEST_MEMORY_KEY, value);
      expect(recallGuest(now)).toBeNull();
      expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
    }
    expect(rememberGuest({ name: "", email: "", phone: "" }, now)).toBe(false);
  });

  it("keeps working when storage is blocked", () => {
    const blocked = () => { throw new Error("blocked"); };
    const access = vi.spyOn(window, "localStorage", "get").mockReturnValue({ setItem: blocked, getItem: blocked, removeItem: blocked } as unknown as Storage);
    expect(rememberGuest(mia, now)).toBe(false);
    expect(recallGuest(now)).toBeNull();
    expect(() => forgetGuest()).not.toThrow();
    access.mockImplementation(blocked);
    expect(rememberGuest(mia, now)).toBe(false);
    expect(recallGuest(now)).toBeNull();
    expect(() => forgetGuest()).not.toThrow();
  });
});
