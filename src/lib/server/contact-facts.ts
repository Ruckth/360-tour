import { api } from "convex/_generated/api";
import type { PublicPayMethod } from "@/lib/booking/guest-switches";
import type { ContactSettings } from "@/lib/contact/resort-contact";
import { readConvex } from "./convex-read";
import { keptRead } from "./kept-read";

/** Also what the line under Book says, so it is in the first HTML and nothing moves. */
export type ContactFacts = ContactSettings & { businessName: string; cancellationText: string | null; paymentMethods: PublicPayMethod[] };

const FRESH_MS = 60_000;

const kept = keptRead<{ contact: ContactFacts; at: number }>(async () => {
  const [profile, switches] = await Promise.all([
    readConvex((client) => client.query(api.settings.settings.publicProfile, {})),
    readConvex((client) => client.query(api.settings.guestPayments.publicSwitches, {})),
  ]);
  if (!profile) return null;
  const { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address, mapsUrl } = profile;
  return { at: Date.now(), contact: { businessName, contactEmail, contactPhone, whatsapp, lineId, lineUrl, address, mapsUrl,
    cancellationText: profile.guestPolicy.cancellationText, paymentMethods: switches?.paymentMethods ?? [] } };
}, FRESH_MS, true);

/**
 * The public contact details for the first HTML of every guest page; null when they couldn't be read in
 * time. `current`: Settings answered within the last minute, so the page may go to the shared cache.
 */
export async function getContactFacts(): Promise<{ contact: ContactFacts | null; current: boolean }> {
  const read = await kept();
  return { contact: read?.contact ?? null, current: read !== null && Date.now() - read.at < FRESH_MS };
}
