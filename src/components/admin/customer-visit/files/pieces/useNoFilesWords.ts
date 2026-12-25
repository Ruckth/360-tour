import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";

/** Together these open every photo and paper. */
const EVERY_FILE: readonly CustomerPermission[] = ["photoSee", "healthSee", "forms", "care"];
const CLOSED = "No files you can open.";

/**
 * What an empty list of this customer's files says; undefined while asking. "No files yet" only when it is
 * certainly so: every switch above, health records on, and their agreement not withdrawn (withdrawn health
 * papers are kept but not listed). With health records switched off, older health files may be kept and
 * hidden, so it says there are none to show. Says only what this person may open, never what exists.
 */
export function useNoFilesWords(customerId: Id<"customers">, permissions: readonly CustomerPermission[]): string | undefined {
  const all = EVERY_FILE.every(permission => permissions.includes(permission));
  const status = useQuery(api.visits.health.status, all ? { customerId } : "skip");
  if (!all) return CLOSED;
  if (!status) return undefined;
  if (status.consent?.state === "withdrawn") return CLOSED;
  return status.on ? "No files yet" : "No files to show";
}
