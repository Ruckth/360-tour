// @vitest-environment happy-dom
import React, { act, useState, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import type { PublicVilla } from "@/lib/villas";
import { PriceComparison } from "@/components/pricing/PriceComparison";
import { HomeHero } from "@/components/home/HomeHero";
import { HomeQuickBooking } from "@/components/home/HomeQuickBooking";
// Loaded up front, so the quick-booking form's lazy date picker resolves within one render.
import "@/components/booking/BookingDatePicker";
import { LocationMapPreview } from "@/components/home/LocationMapPreview";
import { VillaCard } from "@/components/home/VillaCard";
import { MobileStickyBar } from "@/components/booking/MobileStickyBar";
import { RoomDetailClient } from "@/components/rooms/RoomDetailClient";
import { LeadCapture } from "@/components/tour/LeadCapture";
import { TourViewerContent } from "@/components/tour/TourViewerContent";
import { useTourOpener } from "@/lib/interaction/use-modal-focus";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  mutation: vi.fn(),
  query: vi.fn(),
  searchParams: new URLSearchParams(),
  liveRooms: [{ id: "pv-living", name: "Living Area", imagePath: "/tour/living.jpg", hotspots: [] }],
}));

vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace, prefetch: mocks.prefetch }),
  usePathname: () => "/rooms/pool-villa",
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: ReactNode; [key: string]: unknown }) =>
    React.createElement("a", { href, ...rest }, children),
}));

vi.mock("@/platform/image", () => ({
  default: ({ src, alt, className }: { src: string; alt: string; className?: string }) =>
    React.createElement("img", { src, alt, className }),
}));

vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ userId: null }),
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useQuery: () => undefined,
  useQueries: () => ({}),
  useConvex: () => ({ mutation: mocks.mutation, query: mocks.query }),
}));

vi.mock("@/lib/tour/use-live-tour-rooms", () => ({
  useLiveTourRooms: () => ({ rooms: mocks.liveRooms, fresh: true }),
}));

const sampleVilla: PublicVilla = {
  id: "pool-villa",
  slug: "pool-villa",
  name: "Tideglass Pool Residence",
  tagline: "Private infinity pool overlooking the bay",
  description: "Spacious hillside sanctuary.",
  pricePerNight: 550000,
  currency: "THB",
  maxGuests: 4,
  bedrooms: 2,
  bathrooms: 2,
  area: 180,
  images: ["/img/1.webp", "/img/2.webp", "/img/3.webp", "/img/4.webp"],
  amenities: ["Private pool"],
  tourRoomIds: ["pv-living"],
  directDiscountPercent: 1500,
};

let root: Root | null = null;

async function renderIntl(node: ReactNode, locale = "en", messages = en) {
  const intl = { locale, messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(IntlProvider, intl, node));
    await Promise.resolve();
  });
  return container;
}

describe("Slice 2: Home, rooms, reviews, and 360 tour UX", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.push.mockReset();
    mocks.replace.mockReset();
    mocks.prefetch.mockReset();
    mocks.mutation.mockReset();
    mocks.query.mockReset();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { motion: "full", reducedMotion: false, elapsed: 900, videoSources: 1 },
    { motion: "reduced", reducedMotion: true, elapsed: 15_000, videoSources: 0 },
  ])("G07: HomeHero shows no playback button with $motion motion", async ({ motion, reducedMotion, elapsed, videoSources }) => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: reducedMotion,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

    const container = await renderIntl(React.createElement(HomeHero));
    const hero = container.querySelector('[data-testid="home-hero"]')!;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(elapsed);
    });

    expect(hero.querySelector("button[aria-pressed]")).toBeNull();
    expect(hero.getAttribute("data-hero-motion")).toBe(motion);
    expect(hero.getAttribute("data-hero-step")).toBe("0");
    expect(hero.querySelectorAll("video source")).toHaveLength(videoSources);
  });

  it("G08: HomeQuickBooking opens Check-in calendar on blank Book submit without showing an error", async () => {
    const container = await renderIntl(React.createElement(HomeQuickBooking));
    expect(container.querySelector('[data-testid="booking-check-in"]')).not.toBeNull();
    const bookButton = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      bookButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const grid = document.querySelector('[role="grid"]');
    expect(grid).not.toBeNull();
    expect(document.activeElement).toBe(grid!.querySelector("button:not([disabled])"));
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each([
    { currency: "THB", price: 550000, discount: 1500, direct: "฿4,675", standard: "฿5,500" },
    { currency: "EUR", price: 12345, discount: 1255, direct: "€107.96", standard: "€123.45" },
    { currency: "USD", price: 12345, discount: 0, direct: "$123.45", standard: null },
  ])("G09 & G13: villa prices agree for $currency with discount $discount", async ({ currency, price, discount, direct, standard }) => {
    const property = { ...sampleVilla, currency, pricePerNight: price, directDiscountPercent: discount };
    const container = await renderIntl(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(VillaCard, { property }),
        React.createElement(PriceComparison, { property }),
        React.createElement(MobileStickyBar, {
          propertyId: property.id,
          pricePerNight: price,
          directDiscountPercent: discount,
          currency,
        }),
      ),
    );
    const cardRate = container.querySelector('[data-testid="villa-card-rate"]')!;
    expect(cardRate.textContent).toContain(direct);
    if (standard) {
      expect(cardRate.querySelector("s")?.textContent).toBe(standard);
      expect(cardRate.textContent).toContain(en.Pricing.standardRate);
      expect(cardRate.textContent).toContain(en.Villa.directRate);
    } else {
      expect(cardRate.querySelector("s")).toBeNull();
    }
    expect(container.querySelector('[data-testid="mobile-sticky-rate"]')?.textContent).toContain(direct);
    expect(container.querySelector("aside")?.textContent).toContain(direct);
  });

  it("G10: LocationMapPreview shows the address on a plain card, with no stock photo and no map point from the code", async () => {
    const container = await renderIntl(
      React.createElement(LocationMapPreview, {
        resortName: "Auralis Cove Retreat",
        address: "88/8 Moo 3, Bophut",
        openInMapsLabel: "Open in Google Maps",
        showInteractiveMapLabel: "Show interactive map",
      }),
    );
    expect(container.querySelector("iframe")).toBeNull();
    const directions = container.querySelector<HTMLAnchorElement>('[data-testid="location-directions-link"]')!;
    expect(directions.getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=88%2F8%20Moo%203%2C%20Bophut");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-testid="location-card"]')?.textContent).toContain("88/8 Moo 3, Bophut");
    expect(directions.getAttribute("target")).toBe("_blank");

    // The opt-in map stays offline here: happy-dom would otherwise fetch the Google Maps embed.
    const { settings } = (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
    const loading = settings.disableIframePageLoading;
    settings.disableIframePageLoading = true;
    // happy-dom reports each refused frame load on the Node console it was created with.
    const blocked = vi.spyOn((await import("node:console")).default, "error").mockImplementation(() => {});
    try {
      const showMapBtn = container.querySelector("button")!;
      await act(async () => showMapBtn.click());
      expect(container.querySelector("iframe")?.getAttribute("src")).toBe("https://www.google.com/maps?q=88%2F8%20Moo%203%2C%20Bophut&output=embed");
      expect(String(blocked.mock.calls[0]?.[0])).toContain("Iframe page loading is disabled");
    } finally {
      settings.disableIframePageLoading = loading;
      blocked.mockRestore();
    }
  });

  it("G11 & G12: RoomDetailClient supports direct thumbnail selection, counter, boundary state, and non-duplicated mobile tour CTA", async () => {
    const container = await renderIntl(
      React.createElement(RoomDetailClient, { property: sampleVilla }),
    );
    const counter = container.querySelector('[data-testid="room-gallery-counter"]')!;
    expect(counter.textContent?.trim()).toBe("1 / 4");

    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous photo"]')!;
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next photo"]')!;
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true");
    expect(nextBtn.getAttribute("aria-disabled")).toBe("false");

    const thumbs = container.querySelectorAll<HTMLButtonElement>('[data-testid="room-gallery-thumbnails"] button');
    expect(thumbs).toHaveLength(4);

    // Jump straight from photo 1 to photo 4 in 1 activation.
    await act(async () => thumbs[3].click());
    expect(counter.textContent?.trim()).toBe("4 / 4");
    expect(thumbs[3].getAttribute("aria-current")).toBe("true");
    expect(nextBtn.getAttribute("aria-disabled")).toBe("true");
    expect(prevBtn.getAttribute("aria-disabled")).toBe("false");

    // A single in-gallery tour control presents the matching label at each width.
    const openers = container.querySelectorAll('[data-testid="room-gallery-tour"]');
    expect(openers).toHaveLength(1);
    expect(openers[0].getAttribute("aria-haspopup")).toBe("dialog");
    expect(openers[0].querySelector("span")?.textContent).toBe(en.Villa.exploreIn360);
  });

  it("G16: Active TourViewerContent exposes labeled modal dialog, traps Tab focus, and restores opener on close", async () => {
    const visible = document.createElement("div").getClientRects();
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({ ...visible, length: 1 });

    function MockCanvas({ onLoaded }: { onLoaded: () => void }) {
      React.useEffect(() => {
        onLoaded();
      }, [onLoaded]);
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(false);
      const rememberOpener = useTourOpener(open);
      return React.createElement(
        React.Fragment,
        null,
        React.createElement("button", {
          type: "button", id: "opener", onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
            rememberOpener(event.currentTarget);
            setOpen(true);
          },
        }, "Explore 360"),
        open
          ? React.createElement(TourViewerContent, {
              property: sampleVilla,
              onClose: () => setOpen(false),
              Canvas: MockCanvas as never,
            })
          : null,
      );
    }

    const container = await renderIntl(React.createElement(Harness));
    const opener = container.querySelector<HTMLButtonElement>("#opener")!;
    expect(document.activeElement).not.toBe(opener);
    await act(async () => opener.click());

    const dialog = document.querySelector<HTMLElement>('[data-testid="tour-viewer"]')!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("Tideglass Pool Residence 360 tour");
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Tab stays contained inside dialog.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Closing restores focus to opener.
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close tour"]')!;
    await act(async () => {
      closeBtn.click();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(opener);
  });

  it("G18: LeadCapture submits on Enter inside a labeled form, blocks duplicate submission while pending, and retains input on error", async () => {
    let resolveMutation!: () => void;
    mocks.mutation.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveMutation = resolve; }),
    );
    const container = await renderIntl(
      React.createElement(LeadCapture, { propertySlug: "pool-villa", onClose: vi.fn() }),
    );
    const form = container.querySelector("form")!;
    const input = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const label = container.querySelector(`label[for="${input.id}"]`);
    expect(label?.textContent).toBe("Email");

    // Set email value using native setter so React controlled input updates.
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      nativeSetter.call(input, "guest@example.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);

    await act(async () => {
      resolveMutation();
      await Promise.resolve();
    });
    expect(container.textContent).toContain(en.Tour.leadSaved);

    // Error path keeps entered email intact.
    await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    mocks.mutation.mockRejectedValueOnce(new Error("Network failure"));
    const errorContainer = await renderIntl(
      React.createElement(LeadCapture, { propertySlug: "pool-villa", onClose: vi.fn() }),
    );
    const errInput = errorContainer.querySelector<HTMLInputElement>('input[type="email"]')!;
    await act(async () => {
      nativeSetter.call(errInput, "retry@example.com");
      errInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      errorContainer.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(errorContainer.querySelector('[role="alert"]')?.textContent).toContain("Network failure");
    expect(errInput.value).toBe("retry@example.com");
  });
});
