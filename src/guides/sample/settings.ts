import type { Doc } from "convex/_generated/dataModel";
import { mergeSiteSettings, type EffectiveSettings } from "convex/shared/siteSettings";
import { BUSINESS, daysAgo, EMAIL } from "./resort";

// Apart from ./resort, which every frame carries: only a screen that shows the settings brings their rules along.
/** The business profile as Settings shows it, last saved a month ago. */
export const sampleSettings = (): EffectiveSettings & { revision: number; defaultOwnerNotificationEmail: null; defaultOwnerNotificationConfigured: boolean } => {
  const row = {
    // Contacts nobody can reach by mistake: no such area code, and addresses kept free for examples.
    businessName: BUSINESS, tagline: "A resort made up for practice", contactEmail: "stay@example.com", contactPhone: "+66 00 000 1111",
    // Every contact is set: what is left out would show the app's own defaults.
    whatsapp: "+66000001111", lineId: "@sample", lineUrl: "https://example.com/line", address: "1 Sample Road, Sample Bay", updatedAt: daysAgo(30), updatedByEmail: EMAIL,
  };
  return { ...mergeSiteSettings(row as unknown as Doc<"siteSettings">), revision: 3, defaultOwnerNotificationEmail: null, defaultOwnerNotificationConfigured: true };
};
