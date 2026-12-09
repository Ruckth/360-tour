import type { PublicMessages } from "@/lib/i18n/public-content";

export const experienceHeroImage = "/experiences/hero-samui-experiences.png";

/**
 * Resort experience cards and their approved catalog service slugs (W10a-1).
 * `serviceSlug: null` marks an unmapped experience that always falls back to concierge chat with no price.
 * Mapped slugs resolve live from Convex (`services/publicServices.getBySlug`); archived, missing, or
 * unpriced services fall back identically to chat without displaying stale or fabricated prices.
 */
export const experienceItems = [
  {
    id: "privateChef",
    image: "/experiences/private-chef-dining.png",
    icon: "utensils",
    serviceSlug: "private-chef-dinner",
  },
  {
    id: "wellness",
    image: "/experiences/wellness-yoga.png",
    icon: "heart",
    serviceSlug: "thai-massage",
  },
  {
    id: "beachWater",
    image: "/experiences/beach-water-days.png",
    icon: "waves",
    serviceSlug: null,
  },
  {
    id: "arrivalConcierge",
    image: "/experiences/arrival-concierge.png",
    icon: "car",
    // Keep unmapped so a flat transfer price never contradicts the W11 free 3+-night arrival pickup rule.
    serviceSlug: null,
  },
] as const;

export type ExperienceItem = (typeof experienceItems)[number];
export type ExperienceId = ExperienceItem["id"];

export const experienceSteps = [
  { id: "chooseVilla" },
  { id: "sharePreferences" },
  { id: "arriveEffortlessly" },
] as const;

/** `/experiences` metadata copy shared by the Next page and the Start route. */
export function experiencesSeo(messages: PublicMessages) {
  const seo = messages.SEO;
  return {
    title: seo.experiencesTitle,
    description: seo.experiencesDescription,
    ogTitle: seo.experiencesOgTitle,
    image: experienceHeroImage,
  };
}
