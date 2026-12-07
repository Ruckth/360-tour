import { api } from "convex/_generated/api";
import { guestFactsFrom, type GuestFacts } from "@/lib/booking/use-guest-facts";
import { readConvex } from "./convex-read";

/** The public guest facts (W11) for the first HTML; null when Convex can't be read in time. */
export async function getGuestFacts(): Promise<GuestFacts | null> {
  const profile = await readConvex((client) => client.query(api.settings.settings.publicProfile, {}));
  return profile ? guestFactsFrom(profile) : null;
}
