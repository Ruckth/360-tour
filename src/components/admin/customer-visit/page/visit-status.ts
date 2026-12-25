import { resortMidnight } from "convex/shared/time";
import { statusMeta } from "@/components/admin/status-tones";
import { staffDate } from "@/shared/format/dates";
import type { VisitData } from "../types";

/** The badge of a visit. A stay that is over says so instead of "Booked". */
export const visitBadge = (visit: Pick<VisitData, "status" | "ended">) => visit.ended && visit.status !== "cancelled"
  ? { ...statusMeta("appointment", "completed"), label: visit.ended === "checked_out" ? "Checked out" : "Ended" }
  : statusMeta("appointment", visit.status);

/** The day of a visit, a form or a stay: "14 Nov", with its year when that isn't this one. */
export const day = (date: string) => staffDate(resortMidnight(date));
