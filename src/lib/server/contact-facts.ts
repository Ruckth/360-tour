import { api } from "convex/_generated/api";
import type { ContactSettings } from "@/lib/contact/resort-contact";
import { readConvex } from "./convex-read";
import { keptRead } from "./kept-read";

export type ContactFacts = ContactSettings & { businessName: string };

/** The public contact details for the first HTML of every guest page; null when they couldn't be read in time. */
export const getContactFacts = keptRead<ContactFacts>(async () => {
  const profile = await readConvex((client) => client.query(api.settings.settings.publicProfile, {}));
  if (!profile) return null;
  const { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address } = profile;
  return { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address };
});
