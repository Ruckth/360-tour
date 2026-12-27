import type { Doc } from "convex/_generated/dataModel";
import { mergeSiteSettings, type EffectiveSettings } from "convex/shared/siteSettings";
import { daysAgo, EMAIL } from "./resort";

// Apart from ./resort, which every frame carries: only a screen that shows the settings brings their rules along.
/** The business profile as Settings shows it, last saved a month ago. */
export const sampleSettings = (): EffectiveSettings & { revision: number; defaultOwnerNotificationEmail: null; defaultOwnerNotificationConfigured: boolean } => {
  const row = {
    businessName: "Auralis Cove", tagline: "Quiet villas by the sea", contactEmail: "stay@example.com", contactPhone: "+66 77 000 111",
    // Every contact is set: what is left out would show the app's own defaults.
    whatsapp: "+66770000222", lineId: "@auraliscove", lineUrl: "https://line.me/R/ti/p/@auraliscove", address: "12 Moo 5, Koh Samui", updatedAt: daysAgo(30), updatedByEmail: EMAIL,
  };
  return { ...mergeSiteSettings(row as unknown as Doc<"siteSettings">), revision: 3, defaultOwnerNotificationEmail: null, defaultOwnerNotificationConfigured: true };
};
