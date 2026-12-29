// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { SITE_DEFAULTS } from "convex/shared/siteSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPublicMessages } from "@/lib/i18n/messages-loader";

const live = vi.hoisted(() => ({ rule: null as string | null, methods: [] as string[] }));
vi.mock("@/lib/booking/use-guest-facts", () => ({ useGuestFacts: () => ({ policy: { cancellationText: live.rule } }) }));
vi.mock("@/lib/booking/guest-switches", () => ({ useGuestSwitches: () => ({ paymentMethods: live.methods }) }));
vi.mock("@/components/global/ResortContact", () => ({
  useInitialContactFacts: () => null,
  useResortContact: () => ({ whatsapp: "+66 76 000 000", lineUrl: "https://line.example.test/r" }),
}));
import { BookFacts } from "@/components/booking/BookFacts";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const intl = { locale: "en", messages: getPublicMessages("en"), timeZone: "Asia/Bangkok", children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;
const line = async () => {
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(BookFacts))));
  return host.querySelector('[data-testid="book-facts"]')!;
};

describe("the line under Book (314)", () => {
  it("says only how to ask while nothing else is filled in: the example rule is not the resort's", async () => {
    Object.assign(live, { rule: SITE_DEFAULTS.cancellationPolicy, methods: [] });
    const facts = await line();
    expect(facts.textContent).toBe("WhatsAppLINE");
    expect([...facts.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://wa.me/6676000000", "https://line.example.test/r"]);
  });

  it("shows the owner's own rule and the ways to pay that are on", async () => {
    Object.assign(live, { rule: "Free to cancel 7 days ahead.", methods: ["card", "promptpay"] });
    expect((await line()).textContent).toBe("Free to cancel 7 days ahead.Pay by card or Thai QR (PromptPay)WhatsAppLINE");
  });

  it("links a long rule instead of cutting it", async () => {
    Object.assign(live, { rule: "Cancel free of charge until a week before arrival. ".repeat(4), methods: [] });
    const facts = await line();
    expect(facts.querySelector('a[href="/terms#cancellation"]')?.textContent).toBe("Cancellation");
    expect(facts.textContent).not.toContain("a week before");
  });
});
