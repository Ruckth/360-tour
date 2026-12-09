// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ExperiencesView } from "@/components/experiences/ExperiencesView";
import { experienceItems } from "@/lib/data/experiences";
import {
  EXPERIENCE_SERVICE_SLUGS,
  experienceAskHref,
  experienceOptionPrice,
  experiencePriceSummary,
  resolveExperienceService,
  type ExperiencePublicService,
} from "@/lib/data/experience-services";
import { getPublicMessages } from "@/lib/i18n/server-content";

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}));
vi.mock("@/platform/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => React.createElement("img", { src, alt }),
}));

const thaiMassage: ExperiencePublicService = {
  slug: "thai-massage",
  name: "Traditional Thai Massage",
  description: "Restorative Thai massage in your villa.",
  category: "Wellness",
  durationMin: 60,
  price: 240000,
  currency: "THB",
  options: [
    { durationMin: 60, price: 240000 },
    { durationMin: 90, price: 320000 },
    { durationMin: 120, price: 400000 },
  ],
};

const privateChef: ExperiencePublicService = {
  slug: "private-chef-dinner",
  name: "Private Chef Dinner",
  description: "Tailored Thai dinner in your villa.",
  category: "Dining",
  durationMin: 180,
  price: 850000,
  currency: "THB",
  options: [{ durationMin: 180, price: 850000 }],
};

describe("experience service resolution and pricing", () => {
  it("lists only approved non-null service slugs and leaves beachWater and arrivalConcierge unmapped", () => {
    expect(EXPERIENCE_SERVICE_SLUGS).toEqual(["private-chef-dinner", "thai-massage"]);
    const beach = experienceItems.find((item) => item.id === "beachWater")!;
    const arrival = experienceItems.find((item) => item.id === "arrivalConcierge")!;
    expect(beach.serviceSlug).toBeNull();
    expect(arrival.serviceSlug).toBeNull();
    expect(resolveExperienceService(beach, { "thai-massage": thaiMassage })).toBeNull();
    expect(resolveExperienceService(arrival, { "thai-massage": thaiMassage })).toBeNull();
  });

  it("falls back to null for missing, archived (null), zero-price, negative, or non-integer services", () => {
    const wellness = experienceItems.find((item) => item.id === "wellness")!;
    expect(resolveExperienceService(wellness, undefined)).toBeNull();
    expect(resolveExperienceService(wellness, { "thai-massage": null })).toBeNull();
    expect(resolveExperienceService(wellness, {
      "thai-massage": { ...thaiMassage, price: 0, options: [{ durationMin: 60, price: 0 }] },
    })).toBeNull();
    expect(resolveExperienceService(wellness, {
      "thai-massage": { ...thaiMassage, price: -100, options: [{ durationMin: 60, price: -100 }] },
    })).toBeNull();
    expect(resolveExperienceService(wellness, {
      "thai-massage": { ...thaiMassage, price: 12.5, options: [{ durationMin: 60, price: 12.5 }] },
    })).toBeNull();
    expect(resolveExperienceService(wellness, {
      "thai-massage": { ...thaiMassage, slug: "different-slug" },
    })).toBeNull();
  });

  it("formats live multi-length and single-length prices in the guest locale and carries selected length to chat", () => {
    const en = getPublicMessages("en");
    const wellness = experienceItems.find((item) => item.id === "wellness")!;
    const chef = experienceItems.find((item) => item.id === "privateChef")!;

    const resolvedWellness = resolveExperienceService(wellness, { "thai-massage": thaiMassage })!;
    expect(experiencePriceSummary(resolvedWellness, "en", en.ServiceCatalog.fromPrice)).toBe("from ฿2,400");
    expect(experienceOptionPrice(resolvedWellness, "en", 90)).toBe("฿3,200");
    expect(experienceOptionPrice(resolvedWellness, "en", 120)).toBe("฿4,000");
    expect(experienceAskHref("th", resolvedWellness, 90)).toBe("/th/chat?service=thai-massage&duration=90");
    // Invalid duration falls back to the service's default length.
    expect(experienceAskHref("en", resolvedWellness, 45)).toBe("/chat?service=thai-massage&duration=60");

    const resolvedChef = resolveExperienceService(chef, { "private-chef-dinner": privateChef })!;
    expect(experiencePriceSummary(resolvedChef, "en", en.ServiceCatalog.fromPrice)).toBe("฿8,500");
    expect(experienceAskHref("en", resolvedChef)).toBe("/chat?service=private-chef-dinner");

    // Unmapped / missing service falls back cleanly to plain localized chat.
    expect(experienceAskHref("ja", null)).toBe("/ja/chat");
  });

  it("updates the experience chat link when a guest picks another duration chip", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const en = getPublicMessages("en");
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(ExperiencesView, {
          locale: "en",
          publicMessages: en,
          services: {
            "thai-massage": thaiMassage,
            "private-chef-dinner": privateChef,
            "airport-transfer": null,
          },
        }),
      );
    });

    const action = () => container.querySelector<HTMLAnchorElement>('[data-testid="experience-action-wellness"]')!;
    expect(action().getAttribute("href")).toContain("/chat?service=thai-massage&duration=60");
    const ninety = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((radio) => radio.value === "90")!;
    await act(async () => {
      ninety.click();
    });
    expect(ninety.checked).toBe(true);
    expect(action().getAttribute("href")).toContain("/chat?service=thai-massage&duration=90");
    // No mailto-only buttons anywhere on the experiences page.
    expect(container.querySelector('a[href^="mailto:"]')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
});
