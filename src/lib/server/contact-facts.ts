import { api } from "convex/_generated/api";
import type { PublicPayMethod } from "@/lib/booking/guest-switches";
import type { ContactSettings } from "@/lib/contact/resort-contact";
import { readConvex } from "./convex-read";
import { keptRead } from "./kept-read";

/** Also what the line under Book says, so it is in the first HTML and nothing moves. */
export type ContactFacts = ContactSettings & { businessName: string; cancellationText: string | null; paymentMethods: PublicPayMethod[] };

/** The public contact details for the first HTML of every guest page; null when they couldn't be read in time. */
export const getContactFacts = keptRead<ContactFacts>(async () => {
  const [profile, switches] = await Promise.all([
    readConvex((client) => client.query(api.settings.settings.publicProfile, {})),
    readConvex((client) => client.query(api.settings.guestPayments.publicSwitches, {})),
  ]);
  if (!profile) return null;
  const { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address } = profile;
  return { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address,
    cancellationText: profile.guestPolicy.cancellationText, paymentMethods: switches?.paymentMethods ?? [] };
});
