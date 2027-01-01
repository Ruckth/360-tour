// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { keepNextVilla, readNextVilla } from "@/lib/booking/next-villa";

const fixture = vi.hoisted(() => ({ villas: [] as { _id: string; slug: string }[], blocked: {} as Record<string, string[]> | null }));
vi.mock("convex/react", () => ({ useConvex: () => ({}), useQuery: () => fixture.villas }));
vi.mock("@/lib/booking/use-blocked-dates", () => ({ useStayBlockedDates: () => fixture.blocked }));
vi.mock("@/platform/link", () => ({ default: "a" }));

const { NextVillaOffer } = await import("@/components/booking/NextVillaOffer");

const intl = { locale: "en", messages: en, timeZone: "Asia/Bangkok", children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;
const villa = (slug: string) => ({ _id: `${slug}-id`, slug });
async function offer(bookingId = "b1") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NextVillaOffer, { bookingId }))));
  return host;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.sessionStorage.clear();
  fixture.villas = [villa("pool"), villa("garden")];
  fixture.blocked = {};
  keepNextVilla({ bookingId: "b1", property: "pool", checkIn: "2030-01-10", checkOut: "2030-01-12", contact: { guest: { name: "Mali", email: "mali@example.com", phone: { country: "TH", text: "0812345678" } } } });
});
afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("a second villa for the same nights (267)", () => {
  it("links with the dates only, and arms the carried contact when asked", async () => {
    const link = (await offer()).querySelector("a")!;
    expect(link.textContent).toBe(en.Booking.bookAnotherVilla);
    expect(link.getAttribute("href")).toBe("/booking?checkin=2030-01-10&checkout=2030-01-12");
    expect(readNextVilla()?.armed).toBeUndefined();
    link.addEventListener("click", (event) => event.preventDefault());
    await act(async () => link.click());
    expect(readNextVilla()?.armed).toBe(true);
  });

  it("says the others are taken instead of offering them", async () => {
    fixture.blocked = { "garden-id": ["2030-01-11"] };
    const host = await offer();
    expect(host.textContent).toBe(en.Booking.anotherVillaTaken);
    expect(host.querySelector("a")).toBeNull();
  });

  it("offers nothing with one villa, for another booking, or before availability is known", async () => {
    expect((await offer("b2")).textContent).toBe("");
    fixture.blocked = null;
    expect((await offer()).textContent).toBe("");
    fixture.blocked = {};
    fixture.villas = [villa("pool")];
    expect((await offer()).textContent).toBe("");
  });
});
