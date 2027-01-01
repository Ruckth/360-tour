import {
  METRIC_IDS,
  METRIC_META,
  type Condition,
  type KeepRule,
  type Level,
  type MetricId,
  type PayProgramme,
  type UpRule,
} from "convex/shared/staffPay/programme";
import { Plus, Trash2, X } from "lucide-react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { SelectField } from "@/components/ui/select-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  LIST,
  SELLER_METRICS,
  baht,
  defaultMetricCondition,
  groupName,
  metricStepperBounds,
  plural,
} from "./staff-pay-copy";

type Rule = UpRule | KeepRule;

/**
 * Detail editor for an up rule or keep rule: all/any match, months or grace months,
 * conditions with unit steppers, add-metric chips, and automatic/ask settings.
 */
export function RuleEditor({
  rule,
  programme,
  onChange,
  onRemove,
  error,
  footer,
}: {
  rule: Rule;
  programme: PayProgramme;
  onChange: (next: Rule) => void;
  onRemove?: () => void;
  error?: string | null;
  footer?: React.ReactNode;
}) {
  const unusedMetrics = METRIC_IDS.filter((id) => !rule.conditions.some((c) => c.metric === id));

  function updateCondition(index: number, patch: Partial<Condition>) {
    onChange({
      ...rule,
      conditions: rule.conditions.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    });
  }

  function removeCondition(index: number) {
    if (rule.conditions.length <= 1) return;
    onChange({
      ...rule,
      conditions: rule.conditions.filter((_, i) => i !== index),
    });
  }

  function addMetric(metric: MetricId) {
    if (rule.conditions.length >= 8) return;
    onChange({
      ...rule,
      conditions: [...rule.conditions, defaultMetricCondition(metric)],
    });
  }

  const levels = programme.levels;
  const levelIndex = (id: string) => levels.findIndex((l) => l.id === id);

  let upLevelControls: React.ReactNode = null;
  let fromLevel: Level | undefined;
  let toLevel: Level | undefined;
  if (rule.kind === "up") {
    fromLevel = levels.find((l) => l.id === rule.fromLevelId);
    toLevel = levels.find((l) => l.id === rule.toLevelId);
    const takenFrom = new Set(
      programme.rules
        .filter((r): r is UpRule => r.kind === "up" && r.id !== rule.id)
        .map((r) => r.fromLevelId),
    );
    const fromOptions = levels
      .slice(0, Math.max(0, levels.length - 1))
      .map((l) => ({ value: l.id, label: l.name, disabled: takenFrom.has(l.id) }));
    const fromIdx = levelIndex(rule.fromLevelId);
    const toOptions = levels
      .filter((_, idx) => idx > fromIdx)
      .map((l) => ({ value: l.id, label: l.name }));

    upLevelControls = (
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">From level</span>
          <SelectField
            aria-label="From level"
            value={rule.fromLevelId}
            onValueChange={(nextFrom) => {
              const nextFromIdx = levelIndex(nextFrom);
              const currentToIdx = levelIndex(rule.toLevelId);
              const nextTo = currentToIdx > nextFromIdx ? rule.toLevelId : (levels[nextFromIdx + 1]?.id ?? rule.toLevelId);
              onChange({ ...rule, fromLevelId: nextFrom, toLevelId: nextTo });
            }}
            options={fromOptions}
          />
        </div>
        <div className="grid content-start gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">To level</span>
          <SelectField
            aria-label="To level"
            value={rule.toLevelId}
            onValueChange={(nextTo) => onChange({ ...rule, toLevelId: nextTo })}
            options={toOptions}
          />
        </div>
      </div>
    );
  }

  let keepLevelControl: React.ReactNode = null;
  if (rule.kind === "keep") {
    const takenKeep = new Set(
      programme.rules
        .filter((r): r is KeepRule => r.kind === "keep" && r.id !== rule.id)
        .map((r) => r.levelId),
    );
    keepLevelControl = (
      <div className="grid max-w-xs content-start gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Level</span>
        <SelectField
          aria-label="Keep rule level"
          value={rule.levelId}
          onValueChange={(levelId) => onChange({ ...rule, levelId })}
          options={levels.map((l, idx) => ({ value: l.id, label: l.name, disabled: idx === 0 || takenKeep.has(l.id) }))}
        />
      </div>
    );
  }

  return (
    <div className="grid max-w-[760px] gap-4 py-3">
      {upLevelControls}
      {keepLevelControl}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ToggleGroup<"all" | "any">
          variant="segmented"
          tone="subtle"
          sizing="fit"
          value={rule.match}
          onValueChange={(match) => onChange({ ...rule, match })}
          aria-label="Conditions to meet"
        >
          <ToggleGroupItem value="all">All of these</ToggleGroupItem>
          <ToggleGroupItem value="any">Any of these</ToggleGroupItem>
        </ToggleGroup>
        {rule.kind === "up" ? (
          <>
            <span>every month for</span>
            <QuantityStepper
              value={rule.months}
              min={1}
              max={12}
              formatValue={(v) => plural(v, "month")}
              onChange={(months) => onChange({ ...rule, months })}
              decreaseLabel="Fewer months"
              increaseLabel="More months"
              limitMessage="12 months at most"
            />
            <span>running</span>
          </>
        ) : (
          <>
            <span>with</span>
            <QuantityStepper
              value={rule.graceMonths}
              min={1}
              max={6}
              formatValue={(v) => plural(v, "grace month")}
              onChange={(graceMonths) => onChange({ ...rule, graceMonths })}
              decreaseLabel="Fewer grace months"
              increaseLabel="More grace months"
              limitMessage="6 grace months at most"
            />
          </>
        )}
      </div>

      <ul className={LIST} aria-label="Rule conditions">
        {rule.conditions.map((condition, index) => {
          const meta = METRIC_META[condition.metric];
          const bounds = metricStepperBounds(condition.metric);
          return (
            <li key={condition.metric} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm sm:px-4">
              <span className="min-w-0 flex-1 font-medium">{meta.label}</span>
              {/* A phone: the name with its ×, then the comparison in one line under it. */}
              <div className="flex flex-wrap items-center gap-2 max-sm:order-1 max-sm:basis-full">
                <ToggleGroup<"gte" | "lte">
                  variant="segmented"
                  tone="subtle"
                  sizing="fit"
                  value={condition.op}
                  onValueChange={(op) => updateCondition(index, { op })}
                  aria-label={`Comparison for ${meta.label}`}
                >
                  <ToggleGroupItem value="gte">≥</ToggleGroupItem>
                  <ToggleGroupItem value="lte">≤</ToggleGroupItem>
                </ToggleGroup>
                <QuantityStepper
                  value={condition.value}
                  min={bounds.min}
                  max={bounds.max}
                  step={bounds.step}
                  formatValue={bounds.format}
                  onChange={(value) => updateCondition(index, { value })}
                  decreaseLabel={`Lower ${meta.label}`}
                  increaseLabel={`Raise ${meta.label}`}
                  limitMessage={bounds.limitMessage}
                />
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8"
                aria-label={`Remove ${meta.label}`}
                disabled={rule.conditions.length === 1}
                onClick={() => removeCondition(index)}
              >
                <X className="size-4" />
              </Button>
            </li>
          );
        })}
      </ul>

      {unusedMetrics.length > 0 && rule.conditions.length < 8 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Add</span>
          {unusedMetrics.map((metricId) => (
            <button
              key={metricId}
              type="button"
              onClick={() => addMetric(metricId)}
              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-muted px-3 text-xs font-semibold hover:bg-muted/80 pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus aria-hidden className="size-3.5" />
              <span>{METRIC_META[metricId].label}</span>
              {SELLER_METRICS.has(metricId) ? (
                <span className="font-normal text-muted-foreground">· needs seller</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {rule.kind === "up" ? (
        <div className="grid gap-2 border-t border-border pt-3">
          <span className="text-xs font-medium text-muted-foreground">When someone meets it</span>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-[150px] font-medium">Commission group</span>
            <span className="text-muted-foreground">
              {fromLevel ? groupName(programme, fromLevel.groupId) : "—"} → {toLevel ? groupName(programme, toLevel.groupId) : "—"}
            </span>
            <ToggleGroup<"auto" | "ask">
              variant="segmented"
              tone="subtle"
              sizing="fit"
              value={rule.groupChange}
              onValueChange={(groupChange) => onChange({ ...rule, groupChange })}
              aria-label="Commission group change"
            >
              <ToggleGroupItem value="auto" className="h-auto whitespace-normal">From the 1st, automatically</ToggleGroupItem>
              <ToggleGroupItem value="ask">Ask me first</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-[150px] font-medium">Salary</span>
            <span className="text-muted-foreground">
              Suggest {toLevel ? baht(toLevel.salary) : "—"}
            </span>
            <StatusBadge plain tone="warning" label="Always asks you" />
            <InfoTip label="Why salary always asks">
              Fixed pay is part of the employment terms, so a person approves every change. The app only ever suggests a raise; it never lowers salary (in Thailand a pay cut needs the employee’s written consent).
            </InfoTip>
          </div>
        </div>
      ) : (
        <p className="border-t border-border pt-3 text-sm text-muted-foreground">
          Step-down changes the level and commission group only, after you approve. Salary is never lowered.
        </p>
      )}

      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {footer ? (
        <div className="flex flex-wrap gap-2 border-t border-border pt-3">{footer}</div>
      ) : onRemove ? (
        <div className="flex justify-end border-t border-border pt-3">
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            <Trash2 aria-hidden className="size-4" />
            Remove rule
          </Button>
        </div>
      ) : null}
    </div>
  );
}
