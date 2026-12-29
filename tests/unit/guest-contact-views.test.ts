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

const settings = {
  contactEmail: "stay@example.com", contactPhone: "+66 00 000 1111", whatsapp: "+66000001111",
  lineId: "@sample", lineUrl: "https://example.com/line", address: "1 Sample Road, Sample Bay",
};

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

  it("sends the home map, its directions and the enquiry email where Settings says", async () => {
    await show(createElement(HomeView, { locale: "en", messages: en, villas: [] }));
    const section = document.querySelector('[data-testid="location-card"]')!;
    expect(section.textContent).toContain("1 Sample Road, Sample Bay");
    expect(document.querySelector('[data-testid="location-directions-link"]')!.getAttribute("href"))
      .toBe("https://www.google.com/maps/search/?api=1&query=1%20Sample%20Road%2C%20Sample%20Bay");
    expect(links().some((href) => href?.startsWith("mailto:stay@example.com?"))).toBe(true);
    // Nothing on the page claims the tiles come with the villa.
    expect(document.body.textContent).not.toContain("included with every villa");
  });
});
