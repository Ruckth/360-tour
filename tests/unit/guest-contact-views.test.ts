// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";

/** What the live read of `settings.publicProfile` answers. */
const state = vi.hoisted(() => ({ profile: undefined as unknown }));
vi.mock("convex/react", () => ({ useQuery: () => undefined, useQueries: () => ({ data: state.profile }), useMutation: () => vi.fn(), useConvex: () => ({}) }));
vi.mock("@/platform/link", () => ({ default: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => createElement("a", { href, ...rest }, children) }));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/booking/BookingDatePicker", () => ({ BookingRangePicker: () => null }));

import { ResortContactProvider } from "@/components/global/ResortContact";
import { PayHelpLinks } from "@/components/pay/PayResult";
import { HomeView } from "@/components/home/HomeView";
import { TripStayCard } from "@/components/trip/TripStayCard";
import { StayPass } from "@/components/booking/StayPass";

const settings = {
  contactEmail: "stay@example.com", contactPhone: "+66 00 000 1111", whatsapp: "+66000001111",
  lineId: "@sample", lineUrl: "https://example.com/line", address: "1 Sample Road, Sample Bay", mapsUrl: "",
};
const MAPS = "https://maps.app.goo.gl/AbC123";
const stay = {
  propertyName: "Garden Villa", checkIn: "2027-01-10", checkOut: "2027-01-12", checkInLocal: "14:00", checkOutLocal: "11:00",
  nights: 2, guests: 2, reference: "CONF-1", stage: "before", amountPaid: 0, currency: "THB", receipts: [], awaitingPayment: false,
  money: { total: null, paid: 0, refunded: 0, net: 0, owed: 0, refundPending: 0, currency: "THB" },
};
/** Home's map card, My trip's stay card and the success page's stay pass. */
const directions = () => [
  createElement(HomeView, { locale: "en", messages: en, villas: [] }),
  createElement(TripStayCard, { view: stay } as unknown as ComponentProps<typeof TripStayCard>),
  createElement(StayPass, { booking: stay, checks: { done: 3, total: 3 }, slideIn: false, onSlideIn: () => {} } as unknown as ComponentProps<typeof StayPass>),
];
const mapLinks = () => links().filter((href) => /google\.|goo\.gl/.test(href ?? ""));
const button = (name: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === name);

let root: Root;
const links = () => [...document.querySelectorAll("a")].map((link) => link.getAttribute("href"));
function show(node: ReactNode, initial: typeof settings | null = settings) {
  const provided = createElement(ResortContactProvider, { initial } as ComponentProps<typeof ResortContactProvider>, node);
  const page = createElement(IntlProvider, { locale: "en", messages: en, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, provided);
  return act(async () => root.render(page));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.profile = undefined;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("contact details on guest pages", () => {
  it("shows the server's Settings values before anything answers live, then the live ones", async () => {
    await show(createElement(PayHelpLinks));
    expect(links()).toEqual(["/chat", "https://wa.me/66000001111", "https://example.com/line", "mailto:stay@example.com", "tel:+66000001111"]);
    state.profile = { ...settings, contactEmail: "desk@example.com" };
    await show(createElement(PayHelpLinks));
    expect(links()).toContain("mailto:desk@example.com");
  });

  it("keeps the server's values when the live read fails", async () => {
    state.profile = new Error("Server Error");
    await show(createElement(PayHelpLinks));
    expect(links()).toContain("mailto:stay@example.com");
  });

  it("shows the home map card and the enquiry email as Settings says", async () => {
    await show(createElement(HomeView, { locale: "en", messages: en, villas: [] }));
    const section = document.querySelector('[data-testid="location-card"]')!;
    expect(section.textContent).toContain("1 Sample Road, Sample Bay");
    expect(links().some((href) => href?.startsWith("mailto:stay@example.com?"))).toBe(true);
    // Nothing on the page claims the tiles come with the villa.
    expect(document.body.textContent).not.toContain("included with every villa");
  });

  it.each([0, 1, 2])("opens the Google Maps link from Settings for directions (screen %i)", async (screen) => {
    await show(directions()[screen], { ...settings, mapsUrl: MAPS });
    expect(mapLinks()).toEqual([MAPS]);
    expect(button("Copy address")).toBeUndefined();
  });

  it.each([0, 1, 2])("links no map without one, and gives the address to copy instead (screen %i)", async (screen) => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await show(directions()[screen]);
    expect(mapLinks()).toEqual([]);
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).toContain("1 Sample Road, Sample Bay");
    await act(async () => button("Copy address")!.click());
    expect(writeText).toHaveBeenCalledWith("1 Sample Road, Sample Bay");
    expect(button("Address copied")).toBeDefined();
  });
});
