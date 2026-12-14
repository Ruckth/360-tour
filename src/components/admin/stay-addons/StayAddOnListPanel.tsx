import type { Id } from "convex/_generated/dataModel";
import {
  activeStayAddOnQuestionCount,
  STAY_ADD_ON_CHARGE_UNIT_LABELS,
} from "convex/shared/stayAddOns";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { AddOnThumb } from "./StayAddOnFieldsForm";
import {
  D1_PERK_NOTE,
  maxBadgeLabel,
  villasSummary,
  type StayAddOnView,
} from "./stayAddOnForm";

export function StayAddOnListPanel({
  filter,
  activeCount,
  archivedCount,
  visibleItems,
  selectedId,
  creating,
  restoringId,
  listError,
  propertyNames,
  onFilterChange,
  onSelect,
  onQuickRestore,
}: {
  filter: "active" | "archived";
  activeCount: number;
  archivedCount: number;
  visibleItems: readonly StayAddOnView[];
  selectedId: Id<"stayAddOns"> | null;
  creating: boolean;
  restoringId: Id<"stayAddOns"> | null;
  listError: string;
  propertyNames: ReadonlyMap<string, string>;
  onFilterChange: (filter: "active" | "archived") => void;
  onSelect: (id: Id<"stayAddOns">) => void;
  onQuickRestore: (item: StayAddOnView) => void;
}) {
  return (
    <Card className="min-w-0 overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-3">
        <div
          role="group"
          aria-label="Filter stay add-ons"
          className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5"
        >
          <button
            type="button"
            aria-pressed={filter === "active"}
            onClick={() => onFilterChange("active")}
            className={cn(
              "min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11",
              filter === "active"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Active {activeCount}
          </button>
          <button
            type="button"
            aria-pressed={filter === "archived"}
            onClick={() => onFilterChange("archived")}
            className={cn(
              "min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors pointer-coarse:min-h-11",
              filter === "archived"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Archived {archivedCount}
          </button>
        </div>
      </div>

      {listError ? (
        <p role="alert" className="border-b border-border bg-destructive/10 px-3.5 py-2 text-xs text-destructive">
          {listError}
        </p>
      ) : null}

      {visibleItems.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          {filter === "active" ? "No active stay add-ons." : "No archived stay add-ons."}
        </p>
      ) : (
        <ul
          className="divide-y divide-border"
          aria-label={filter === "active" ? "Active stay add-ons" : "Archived stay add-ons"}
        >
          {visibleItems.map((item) => {
            const isSelected = !creating && selectedId === item._id;
            const questionCount = activeStayAddOnQuestionCount(item.questionPreferences);
            const maxLabel = maxBadgeLabel(item, propertyNames);
            return (
              <li
                key={item._id}
                className={cn(
                  "flex min-w-0 items-start gap-2 transition-colors",
                  isSelected ? "bg-primary/5" : "hover:bg-muted/40",
                )}
              >
                <button
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelect(item._id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-start justify-between gap-3 px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <AddOnThumb
                      imageUrl={item.imageUrl}
                      name={item.name}
                      archived={item.status === "archived"}
                    />
                    <div className="grid min-w-0 gap-1">
                      <span className="break-words text-sm font-semibold text-foreground">
                        {item.name}
                      </span>
                      <span className="break-words text-xs text-muted-foreground">
                        {item.status === "archived" && item.archivedAt
                          ? `Archived ${staffDate(item.archivedAt)}`
                          : `${villasSummary(item, propertyNames)} · ${
                              item.vatProfile === "exempt" ? "VAT exempt" : "Standard VAT"
                            } · ${item.noticeHours} h notice`}
                      </span>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {item.status === "archived" ? (
                          <span className="inline-flex rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            Archived
                          </span>
                        ) : null}
                        {item.requiresConfirmation ? (
                          <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                            Needs staff to confirm
                          </span>
                        ) : null}
                        {maxLabel ? (
                          <span className="inline-flex rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {maxLabel}
                          </span>
                        ) : null}
                        {questionCount > 0 ? (
                          <span className="inline-flex rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {questionCount} {questionCount === 1 ? "question" : "questions"}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div className="text-sm font-semibold text-foreground tabular-nums">
                      {formatMoney(item.price, item.currency)}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {STAY_ADD_ON_CHARGE_UNIT_LABELS[item.chargeUnit]}
                    </div>
                  </div>
                </button>

                {item.status === "archived" ? (
                  <div className="shrink-0 py-3 pr-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={restoringId === item._id}
                      onClick={() => onQuickRestore(item)}
                    >
                      {restoringId === item._id ? "Restoring…" : "Restore"}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex items-start gap-2.5 border-t border-border bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0">{D1_PERK_NOTE}</p>
      </div>
    </Card>
  );
}
