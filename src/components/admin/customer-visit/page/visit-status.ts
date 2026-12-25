import { statusMeta } from "@/components/admin/status-tones";
import type { VisitData } from "../types";

/** The badge of a visit. A stay that is over says so instead of "Booked". */
export const visitBadge = (visit: Pick<VisitData, "status" | "ended">) => visit.ended && visit.status !== "cancelled"
  ? { ...statusMeta("appointment", "completed"), label: visit.ended === "checked_out" ? "Checked out" : "Ended" }
  : statusMeta("appointment", visit.status);
