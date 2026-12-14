import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { stayAddOnQuestionCatalog } from "convex/shared/intakeCatalog";
import {
  DEFAULT_STAY_ADD_ON_CURRENCY,
  STAY_ADD_ON_CHARGE_UNIT_LABELS,
  type StayAddOnChargeUnit,
} from "convex/shared/stayAddOns";
import { personLabel } from "@/components/admin/person-label";
import { formatMoney } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";

const HISTORY_KINDS: Record<string, string> = {
  created: "Created",
  updated: "Updated",
  archived: "Archived",
  restored: "Restored",
};

const HISTORY_FIELD_LABELS: Record<string, string> = {
  name: "Name",
  description: "What guests get",
  imageStorageId: "Photo",
  price: "Price",
  chargeUnit: "Charged",
  vatProfile: "VAT",
  noticeHours: "Notice",
  limit: "Maximum",
  propertyScope: "Villas",
  propertyIds: "Selected villas",
  requiresConfirmation: "Needs staff to confirm",
  questionPreferences: "Questions to the guest",
  status: "Status",
};

function formatLimitHistory(value: unknown, propertyNames: ReadonlyMap<string, string>): string {
  if (!value || typeof value !== "object") return "Not set";
  const record = value as Record<string, unknown>;
  if (record.kind === "none") return "No limit";
  if (record.kind === "per_stay") return `Per stay: ${String(record.max ?? "—")}`;
  if (record.kind === "per_property" && record.byPropertyId && typeof record.byPropertyId === "object") {
    const entries = Object.entries(record.byPropertyId as Record<string, unknown>);
    if (!entries.length) return "Per villa type";
    return entries.map(([id, max]) => `${propertyNames.get(id) ?? id}: ${String(max)}`).join(", ");
  }
  return "Not set";
}

function formatPhotoHistory(
  before: unknown,
  after: unknown,
  isCreated: boolean,
): { before: string; after: string } {
  const hadBefore = typeof before === "string" && before.length > 0;
  const hasAfter = typeof after === "string" && after.length > 0;
  if (isCreated) {
    return { before: "", after: hasAfter ? "Added" : "None" };
  }
  if (!hadBefore && hasAfter) return { before: "None", after: "Added" };
  if (hadBefore && !hasAfter) return { before: "Present", after: "Removed" };
  if (hadBefore && hasAfter && before !== after) return { before: "Previous photo", after: "Replaced photo" };
  return { before: hadBefore ? "Present" : "None", after: hasAfter ? "Present" : "None" };
}

function formatHistoryFieldValue(
  field: string,
  value: unknown,
  propertyNames: ReadonlyMap<string, string>,
): string {
  if (value === null || value === undefined) return "Not set";
  if (field === "price" && typeof value === "number") {
    return formatMoney(value, DEFAULT_STAY_ADD_ON_CURRENCY);
  }
  if (field === "chargeUnit" && typeof value === "string") {
    return STAY_ADD_ON_CHARGE_UNIT_LABELS[value as StayAddOnChargeUnit] ?? value;
  }
  if (field === "vatProfile") {
    return value === "exempt" ? "VAT exempt" : "Standard VAT (7% included)";
  }
  if (field === "noticeHours" && typeof value === "number") {
    return `${value} hours`;
  }
  if (field === "limit") {
    return formatLimitHistory(value, propertyNames);
  }
  if (field === "propertyScope") {
    return value === "selected" ? "Only some" : "All villas";
  }
  if (field === "propertyIds" && Array.isArray(value)) {
    if (!value.length) return "All villas";
    return value.map((id) => propertyNames.get(String(id)) ?? String(id)).join(", ");
  }
  if (field === "questionPreferences" && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== "off");
    if (!entries.length) return "None";
    const labels = new Map(stayAddOnQuestionCatalog.map((q) => [q.key, q.label]));
    return entries.map(([k, v]) => `${labels.get(k) ?? k}: ${String(v)}`).join(", ");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value === "" ? "Blank" : String(value);
}

export function StayAddOnHistoryPanel({
  stayAddOnId,
  title,
  propertyNames,
}: {
  stayAddOnId: Id<"stayAddOns">;
  title: string;
  propertyNames: ReadonlyMap<string, string>;
}) {
  const entries = useQuery(api.bookings.stayAddOns.listStayAddOnHistory, { stayAddOnId });

  return (
    <section aria-label={title} className="min-w-0 space-y-3 pt-2">
      <h4 className="text-sm font-semibold text-foreground">{title}</h4>
      {entries === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading history…
        </p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recorded changes yet.</p>
      ) : (
        <ol className="divide-y divide-border">
          {entries.map((entry) => {
            const before = (entry.before && typeof entry.before === "object" ? entry.before : {}) as Record<
              string,
              unknown
            >;
            const after = (entry.after && typeof entry.after === "object" ? entry.after : {}) as Record<
              string,
              unknown
            >;
            const changedFields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
              (field) =>
                HISTORY_FIELD_LABELS[field] &&
                JSON.stringify(before[field]) !== JSON.stringify(after[field]),
            );
            return (
              <li key={entry._id} className="space-y-1.5 py-3 first:pt-0">
                <p className="text-sm font-medium text-foreground">
                  {HISTORY_KINDS[entry.kind] ?? "Updated"}
                </p>
                <p className="break-words text-xs text-muted-foreground">
                  {personLabel(entry.actor)} ·{" "}
                  <time dateTime={new Date(entry.recordedAt).toISOString()}>
                    {staffDateTime(entry.recordedAt)}
                  </time>
                </p>
                {changedFields.length > 0 ? (
                  <dl className="grid gap-1.5 text-xs">
                    {changedFields.map((field) => {
                      if (field === "imageStorageId") {
                        const photoDiff = formatPhotoHistory(
                          before[field],
                          after[field],
                          entry.kind === "created",
                        );
                        return (
                          <div key={field} className="min-w-0">
                            <dt className="font-medium text-foreground">{HISTORY_FIELD_LABELS[field]}</dt>
                            <dd className="break-words text-muted-foreground">
                              {entry.kind === "created" ? (
                                <span className="text-foreground">{photoDiff.after}</span>
                              ) : (
                                <>
                                  <span>{photoDiff.before}</span> <span aria-label="changed to">→</span>{" "}
                                  <span className="text-foreground">{photoDiff.after}</span>
                                </>
                              )}
                            </dd>
                          </div>
                        );
                      }
                      return (
                        <div key={field} className="min-w-0">
                          <dt className="font-medium text-foreground">{HISTORY_FIELD_LABELS[field]}</dt>
                          <dd className="break-words text-muted-foreground">
                            {entry.kind === "created" ? (
                              <span className="text-foreground">
                                {formatHistoryFieldValue(field, after[field], propertyNames)}
                              </span>
                            ) : (
                              <>
                                <span>{formatHistoryFieldValue(field, before[field], propertyNames)}</span>{" "}
                                <span aria-label="changed to">→</span>{" "}
                                <span className="text-foreground">
                                  {formatHistoryFieldValue(field, after[field], propertyNames)}
                                </span>
                              </>
                            )}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
