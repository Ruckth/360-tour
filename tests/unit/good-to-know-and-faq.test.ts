// @vitest-environment happy-dom
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestPolicy } from "convex/shared/guestPolicy";
import { APPROVED_FAQ_IDS, buildFaqJsonLd, FaqView } from "@/components/faq/FaqView";
import { GoodToKnow } from "@/components/policies/GoodToKnow";
import { locales } from "@/i18n/routing";
import { getPublicMessages, getRouteScopedMessages } from "@/lib/i18n/server-content";
import { IntlProvider } from "use-intl";
import { loadStartFaqData } from "@/start-app/routes/{-$locale}.faq";

const convexMock = vi.hoisted(() => ({
  profile: undefined as Record<string, unknown> | undefined,
  switches: undefined as Record<string, unknown> | Error | undefined,
}));

vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    return convexMock.profile;
  },
  useQueries: () => ({ switches: convexMock.switches }),
}));

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement("a", { href, "data-router-link": "true", ...rest }, children),
}));

const samplePolicy: GuestPolicy = {
  checkInLocal: "15:00",
  checkOutLocal: "10:30",
  cancellationText: "Free cancellation up to 7 days before arrival.",
  newStayHoldMinutes: 45,
  policyRevision: 3,
};

function renderWithIntl(node: React.ReactElement, locale: (typeof locales)[number] = "en") {
  const messages = getPublicMessages(locale);
  const errors: unknown[] = [];
  const html = renderToStaticMarkup(
    React.createElement(
      IntlProvider,
      {
        locale,
        messages,
        timeZone: "Asia/Bangkok",
        onError: (err: unknown) => errors.push(err),
      } as unknown as React.ComponentProps<typeof IntlProvider>,
      node,
    ),
  );
  expect(errors, `intl errors for ${locale}`).toEqual([]);
  return html;
}

beforeEach(() => {
  convexMock.profile = undefined;
  convexMock.switches = undefined;
});

describe("GoodToKnow policy panel", () => {
  it("renders nothing when guestPolicyPanels switch is off or not yet loaded", () => {
    expect(renderWithIntl(React.createElement(GoodToKnow, { policy: samplePolicy, enabled: false }))).toBe("");
    expect(renderWithIntl(React.createElement(GoodToKnow, { policy: samplePolicy }))).toBe("");
  });

  it("renders live Settings times, verbatim cancellation, enabled payment methods, guest limit, and optional FAQ link", () => {
    const html = renderWithIntl(
      React.createElement(GoodToKnow, {
        enabled: true,
        policy: samplePolicy,
        paymentMethods: ["card", "promptpay"],
        maxGuests: 4,
        showFaqLink: true,
      }),
    );
    document.body.innerHTML = html;
    expect(document.querySelector('[data-testid="good-to-know-times"]')?.textContent).toBe("Check-in from 15:00 · Check-out by 10:30");
    expect(document.querySelector('[data-testid="good-to-know-cancellation"]')?.textContent).toBe(samplePolicy.cancellationText);
    const payText = document.querySelector('[data-testid="good-to-know-payments"]')?.textContent ?? "";
    expect(payText).toContain("card");
    expect(payText).toContain("Thai QR (PromptPay)");
    expect(payText).not.toContain("bank transfer");
    expect(document.querySelector('[data-testid="good-to-know-guests"]')?.textContent).toBe("Up to 4 guests");
    const faqLink = document.querySelector<HTMLAnchorElement>('[data-testid="good-to-know-faq-link"]');
    expect(faqLink?.getAttribute("href")).toBe("/faq");
    expect(faqLink?.getAttribute("data-router-link")).toBe("true");
  });

  it("hides absent cancellation policy, empty payment methods, and disabled FAQ link with no empty headings", () => {
    const html = renderWithIntl(
      React.createElement(GoodToKnow, {
        enabled: true,
        policy: { ...samplePolicy, cancellationText: null },
        paymentMethods: [],
        showFaqLink: false,
      }),
    );
    document.body.innerHTML = html;
    expect(document.querySelector('[data-testid="good-to-know-times"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-cancellation"]')).toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-payments"]')).toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-guests"]')).toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-faq-link"]')).toBeNull();

    // Renders nothing at all when no policy facts exist (never an empty heading).
    expect(
      renderWithIntl(
        React.createElement(GoodToKnow, {
          enabled: true,
          policy: null,
          paymentMethods: [],
          showFaqLink: true,
        }),
      ),
    ).toBe("");
  });

  it("respects frozen StayTerms and plainLinks for My trip", () => {
    const html = renderWithIntl(
      React.createElement(GoodToKnow, {
        enabled: true,
        policy: samplePolicy,
        cancellationTerms: { saved: true, cancellationText: "Non-refundable promotional rate." },
        paymentMethods: ["transfer"],
        showFaqLink: true,
        plainLinks: true,
      }),
      "th",
    );
    document.body.innerHTML = html;
    expect(document.querySelector('[data-testid="good-to-know-cancellation"]')?.textContent).toBe("Non-refundable promotional rate.");
    const faqLink = document.querySelector<HTMLAnchorElement>('[data-testid="good-to-know-faq-link"]');
    expect(faqLink?.getAttribute("href")).toBe("/th/faq");
    expect(faqLink?.getAttribute("data-router-link")).toBeNull();

    // Unsaved legacy stay terms never substitute today's Settings cancellation text.
    const legacyHtml = renderWithIntl(
      React.createElement(GoodToKnow, {
        enabled: true,
        policy: samplePolicy,
        cancellationTerms: { saved: false },
        paymentMethods: [],
      }),
    );
    document.body.innerHTML = legacyHtml;
    expect(document.querySelector('[data-testid="good-to-know-cancellation"]')).toBeNull();
  });

  it("on My trip (WIRE-2 D1) shows only the times and a plain FAQ link, even with live terms and ways to pay", () => {
    convexMock.profile = { guestPolicyPanels: true, guestFaq: true, guestPolicy: samplePolicy };
    convexMock.switches = { paymentMethods: ["card", "transfer"] };
    document.body.innerHTML = renderWithIntl(
      React.createElement(GoodToKnow, { cancellationTerms: { saved: false }, paymentMethods: [], plainLinks: true }),
      "ja",
    );
    expect(document.querySelector('[data-testid="good-to-know-times"]')?.textContent).toContain("15:00");
    expect(document.querySelector('[data-testid="good-to-know-cancellation"]')).toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-payments"]')).toBeNull();
    expect(document.querySelector('[data-testid="good-to-know-guests"]')).toBeNull();
    const faqLink = document.querySelector<HTMLAnchorElement>('[data-testid="good-to-know-faq-link"]');
    expect(faqLink?.getAttribute("href")).toBe("/ja/faq");
    expect(faqLink?.getAttribute("data-router-link")).toBeNull();
  });

  it("never throws when publicSwitches fails, keeping host pages and FaqView rendering cleanly", () => {
    convexMock.switches = new Error("network down");
    const panelHtml = renderWithIntl(
      React.createElement(GoodToKnow, {
        enabled: true,
        policy: samplePolicy,
      }),
    );
    document.body.innerHTML = panelHtml;
    expect(document.querySelector('[data-testid="good-to-know-times"]')?.textContent).toBe("Check-in from 15:00 · Check-out by 10:30");
    expect(document.querySelector('[data-testid="good-to-know-payments"]')).toBeNull();

    const faqHtml = renderWithIntl(
      React.createElement(FaqView, {
        initialPolicy: samplePolicy,
        initialAllInRates: false,
        initialPaymentMethods: ["card"],
      }),
    );
    document.body.innerHTML = faqHtml;
    expect(document.querySelector('[data-testid="faq-item-payment"]')?.textContent).toContain("card");
  });
});

describe("FaqView approved content, live facts, and JSON-LD", () => {
  it("renders 12 approved questions in all 11 locales with live Settings facts and valid FAQPage JSON-LD", () => {
    expect(APPROVED_FAQ_IDS.length).toBe(12);
    for (const locale of locales) {
      const html = renderWithIntl(
        React.createElement(FaqView, {
          initialPolicy: samplePolicy,
          initialAllInRates: false,
          initialPaymentMethods: ["transfer", "card"],
        }),
        locale,
      );
      document.body.innerHTML = html;
      const items = document.querySelectorAll("details");
      expect(items, locale).toHaveLength(12);
      expect(items[0]?.hasAttribute("open")).toBe(true);
      expect(html, locale).toContain("15:00");
      expect(html, locale).toContain("10:30");
      expect(html, locale).toContain("45");
      expect(html, locale).toContain(samplePolicy.cancellationText!);
      const ldScript = document.querySelector('script[type="application/ld+json"]');
      expect(ldScript, locale).not.toBeNull();
      const parsed = JSON.parse(ldScript!.textContent ?? "{}") as {
        "@type": string;
        mainEntity: { "@type": string; name: string; acceptedAnswer: { "@type": string; text: string } }[];
      };
      expect(parsed["@type"]).toBe("FAQPage");
      expect(parsed.mainEntity).toHaveLength(12);
    }
  });

  it("escapes '<' in FAQPage JSON-LD and omits disabled payment methods, late checkout when >= 14:00, and allInRates when false", () => {
    const policyWithTag: GuestPolicy = {
      checkInLocal: "15:00",
      checkOutLocal: "14:00",
      cancellationText: "Cancel </script><script>alert(1)</script> anytime.",
      newStayHoldMinutes: 30,
      policyRevision: 4,
    };
    const html = renderWithIntl(
      React.createElement(FaqView, {
        initialPolicy: policyWithTag,
        initialAllInRates: false,
        initialPaymentMethods: ["transfer"],
      }),
    );
    expect(html).not.toContain("</script><script>");
    expect(html).toContain("\\u003c/script>");
    document.body.innerHTML = html;
    const payItem = document.querySelector('[data-testid="faq-item-payment"]')?.textContent ?? "";
    expect(payItem).toContain("bank transfer");
    expect(payItem).not.toContain("PromptPay");
    expect(payItem).not.toContain("card");
    const checkInItem = document.querySelector('[data-testid="faq-item-checkInOut"]')?.textContent ?? "";
    expect(checkInItem).not.toContain("late check-out");
    const directItem = document.querySelector('[data-testid="faq-item-directBooking"]')?.textContent ?? "";
    expect(directItem).not.toContain("VAT");

    expect(buildFaqJsonLd([{ id: "cancellation", question: "Q?", paragraphs: ["a<b"], plainText: "a<b" }]))
      .toContain("\\u003cb");
  });

  it("uses honest fallbacks when cancellation policy is blank and no payment methods are switched on", () => {
    const html = renderWithIntl(
      React.createElement(FaqView, {
        initialPolicy: { ...samplePolicy, cancellationText: null },
        initialAllInRates: true,
        initialPaymentMethods: [],
      }),
    );
    document.body.innerHTML = html;
    expect(document.querySelector('[data-testid="faq-item-cancellation"]')?.textContent)
      .toContain("Ask our team for the current cancellation terms before you pay.");
    expect(document.querySelector('[data-testid="faq-item-payment"]')?.textContent)
      .toContain("Contact our team before you pay");
    expect(document.querySelector('[data-testid="faq-item-directBooking"]')?.textContent)
      .toContain("VAT and service charge");
  });
});

describe("FAQ route loader gating (guestFaq switch)", () => {
  it("fails closed with 404, noindex, and no-store when guestFaq is off or profile cannot be read", async () => {
    for (const profile of [null, { guestFaq: false, guestPolicy: samplePolicy, allInRates: false }]) {
      const setResponseStatus = vi.fn();
      const setResponseHeader = vi.fn();
      const getFaqMessages = vi.fn();
      const result = await loadStartFaqData("th", {
        getPublicProfile: async () => profile,
        getPublicSwitches: async () => ({ paymentMethods: ["card"] }),
        getFaqMessages,
        siteUrl: () => "https://resort.example",
        isRpcRequest: () => false,
        setResponseStatus,
        setResponseHeader,
      });
      expect(result).toEqual({ status: "not_found" });
      expect(setResponseStatus).toHaveBeenCalledWith(404, "Not Found");
      expect(setResponseHeader).toHaveBeenCalledWith("X-Robots-Tag", "noindex");
      expect(setResponseHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(getFaqMessages).not.toHaveBeenCalled();
    }
  });

  it("returns 200 with canonical URL, live facts, and route-scoped Faq messages when guestFaq is on", async () => {
    const setResponseStatus = vi.fn();
    const setResponseHeader = vi.fn();
    const result = await loadStartFaqData("th", {
      getPublicProfile: async () => ({ guestFaq: true, guestPolicy: samplePolicy, allInRates: true }),
      getPublicSwitches: async () => ({ paymentMethods: ["transfer", "card"] }),
      getFaqMessages: (locale) => getRouteScopedMessages(locale, "faq"),
      siteUrl: () => "https://resort.example/",
      isRpcRequest: () => false,
      setResponseStatus,
      setResponseHeader,
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.data.canonicalUrl).toBe("https://resort.example/th/faq");
    expect(result.data.policy).toEqual(samplePolicy);
    expect(result.data.allInRates).toBe(true);
    expect(result.data.paymentMethods).toEqual(["transfer", "card"]);
    expect(Object.keys(result.data.messages)).toEqual(["Faq"]);
    expect(setResponseStatus).not.toHaveBeenCalled();
  });
});
