import { rootRouteId } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { getPublicMessages } from "@/lib/i18n/messages-loader";
import { localizePropertyLike } from "@/lib/i18n/public-content";
import { LINK_CARD, previewPicture } from "@/lib/link-preview";
import { LEGAL_UPDATED, sitemapEntries } from "@/lib/server/search-index";
import { resortStructuredData, villaStructuredData } from "@/lib/structured-data";
import { guestHead, resortFactsFrom } from "@/start-app/guest/guest-route";
import type { PublicVilla } from "@/lib/villas";

const upload = "https://media.example.test/villa.webp";
const matches = (contact: object | null) => [{
  routeId: rootRouteId,
  loaderData: { locale: "th", messages: getPublicMessages("th"), resort: "Auralis", site: "https://resort.example", contact },
}];
const villa: PublicVilla = {
  id: "sky-house", slug: "sky-house", name: "Sky House", tagline: "", description: "Above the bay.", pricePerNight: 1_000_000,
  currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100, images: [upload], amenities: [], tourRoomIds: [],
  directDiscountPercent: 1000,
};

describe("shared links (151, 305, 320)", () => {
  it("shows an uploaded villa photo, and the plain card for shipped or stock pictures", () => {
    expect(previewPicture(["/pool-villa-veranda-view.webp", "https://images.unsplash.com/photo-1", upload])).toBe(upload);
    expect(previewPicture(["/pool-villa-veranda-view.webp", "https://images.unsplash.com/photo-1"])).toBe(LINK_CARD);
    expect(previewPicture([])).toBe(LINK_CARD);
  });
});

describe("demo pictures that are not the villa (170, 305)", () => {
  it("leaves a villa without a picture rather than showing a garden mock-up or a dinner plate", () => {
    const images = ["/garden-image.webp", "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&h=800&fit=crop"];
    expect(localizePropertyLike({ ...villa, images }, getPublicMessages("en"), "en").images).toEqual([]);
    expect(localizePropertyLike({ ...villa, images: [...images, upload] }, getPublicMessages("en"), "en").images).toEqual([upload]);
  });
});

describe("what search engines are told (313, 317)", () => {
  it("gives a page its own address in the visitor's language and the resort as Settings has it", () => {
    const contact = { businessName: "Auralis Cove", contactPhone: "+66 76 000 000", contactEmail: "", address: "1 Beach Road" };
    const head = guestHead(matches(contact), () => ({ path: "/", structured: (facts, url) => resortStructuredData("LodgingBusiness", facts, url) }));
    expect(head.links).toEqual([{ rel: "canonical", href: "https://resort.example/th" }]);
    const data = head.meta.find((tag) => "script:ld+json" in tag) as { "script:ld+json": Record<string, unknown> };
    expect(data["script:ld+json"]).toMatchObject({
      "@type": "LodgingBusiness", name: "Auralis Cove", telephone: "+66 76 000 000", address: "1 Beach Road", url: "https://resort.example/th",
    });
    // An empty field keeps the value from the code; nothing is invented.
    expect(data["script:ld+json"].email).toBe(resortFactsFrom(matches(null))!.email);
    expect(data["script:ld+json"]).not.toHaveProperty("geo");
  });

  it("offers a villa at its direct price for one night", () => {
    const facts = resortFactsFrom(matches(null))!;
    expect(villaStructuredData(villa, facts, "https://resort.example/rooms/sky-house", upload)).toMatchObject({
      "@type": ["Accommodation", "Product"], image: upload,
      offers: { "@type": "Offer", price: 9000, priceCurrency: "THB" },
      containedInPlace: { "@type": "LodgingBusiness", url: "https://resort.example/" },
    });
  });
});

describe("sitemap (318, 319)", () => {
  it("lists privacy and terms in every language, and dates and photos a villa really has", () => {
    vi.stubEnv("VITE_SITE_URL", "https://resort.example");
    const entries = sitemapEntries(["sky-house", "old"], {
      villas: [
        { slug: "sky-house", images: ["/pool-villa-veranda-view.webp", upload], changedAt: Date.UTC(2026, 10, 2, 3) },
        { slug: "old", images: [], changedAt: null },
      ],
    });
    const at = (path: string) => entries.find((entry) => entry.url.endsWith(path))!;
    expect(at("/th/privacy").lastModified).toBe(LEGAL_UPDATED);
    expect(at("/ja/terms")).toBeDefined();
    expect(at("/rooms/sky-house")).toMatchObject({ lastModified: "2026-11-02", images: [upload] });
    expect(at("/rooms/old")).not.toHaveProperty("lastModified");
    expect(at("/rooms/old")).not.toHaveProperty("images");
    expect(at("/services")).not.toHaveProperty("lastModified");
    vi.unstubAllEnvs();
  });
});
