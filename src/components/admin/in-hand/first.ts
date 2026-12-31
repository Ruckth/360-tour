import type { Doc, Id } from "convex/_generated/dataModel";
import { resortTodayIso } from "convex/shared/time";
import { massageAsk } from "@/lib/admin/in-hand/calendar";
import { serviceOption } from "@/lib/service-options";
import { readLastLengths, readLastService } from "./last-massage";
import type { HandStart } from "./scene";

/** New starts with the massage booked last on this device, as long as the therapist whose time was tapped does it. */
export function firstMassage(services: readonly Doc<"services">[], staffId?: Id<"staff">) {
  const fits = (service: Doc<"services">) => !staffId || service.staffIds.includes(staffId), last = readLastService();
  const service = services.find((one) => one._id === last && fits(one)) ?? services.find(fits) ?? services[0];
  return { service, durationMin: serviceOption(service, readLastLengths()[service._id]).durationMin };
}

/** The bar's first question (use-places.ts), word for word: the page asks it while the bar's code is still on its way. */
export function firstQuestion(services: readonly Doc<"services">[], { date, wanted }: Pick<HandStart, "date" | "wanted">) {
  const { service, durationMin } = firstMassage(services, wanted?.staffId), today = resortTodayIso();
  return { people: [massageAsk(service, { serviceId: service._id, durationMin, addOnIds: [] })], dates: [date < today ? today : date] };
}
