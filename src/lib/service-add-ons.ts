import type { Doc } from "convex/_generated/dataModel";
import { formatMoney } from "@/shared/format";

type AddOn = Pick<Doc<"serviceAddOns">, "durationMin" | "price" | "currency">;

/** "+15 min", or "No extra time" for an add-on like an oil upgrade. */
export const addOnMinutesLabel = (minutes: number) => (minutes > 0 ? `+${minutes.toLocaleString("en-US")} min` : "No extra time");

/** "+15 min · ฿400" for staff lists. */
export const addOnTerms = (addOn: AddOn) => `${addOnMinutesLabel(addOn.durationMin)} · ${formatMoney(addOn.price, addOn.currency)}`;
