import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { VisitData } from "../../types";

/**
 * Which of pressure and scent the form asked on the step asks: its answer goes into the map
 * (visits/answers), so the pickers for those are left out. `active`: that form is on screen.
 */
export function useAskedChoices(visit: VisitData, active: boolean): ReadonlySet<string> {
  const form = useQuery(api.visits.answers.prepare, active && visit.ask ? { visit: visit.key, formKey: visit.ask } : "skip");
  return new Set(form?.questions.filter((question) => (question.key === "pressure" || question.key === "scent") && question.sensitivity === "plain").map((question) => question.key));
}
