import type { ExperienceServicesMap } from "@/lib/data/experience-services";
import { keptRead } from "./kept-read";
import { readPublicService } from "./services";

/** The services a home amenity tile takes its price from; a price is never written in the code. */
export const AMENITY_SERVICE_SLUGS = { airportTransfer: "airport-transfer", yogaMeditation: "private-yoga" } as const;

/** Null when any read failed: the tiles then show no price and the page is not kept. */
export const getAmenityServices = keptRead<ExperienceServicesMap>(async () => {
  const reads = await Promise.all(Object.values(AMENITY_SERVICE_SLUGS).map(async (slug) => ({ slug, read: await readPublicService(slug) })));
  return reads.every(({ read }) => read) ? Object.fromEntries(reads.map(({ slug, read }) => [slug, read!.service])) : null;
});
