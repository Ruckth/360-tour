import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { monthOf } from "convex/shared/calendar";
import { addDays } from "convex/shared/dates";
import { sameValue } from "convex/shared/referralProgram";
import {
  firstOfNextMonth,
  foldPlan,
  hireDateProblem,
  isSalaryLower,
  planChangeProblems,
  type PlanChange,
  type PlanGroup,
  type Salary,
} from "convex/shared/staffPay/plans";
import { resortTodayIso } from "convex/shared/time";
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { PayPlanEditor } from "./PayPlanEditor";
import {
  CANCEL_PLAN_CHIPS,
  LIST,
  SALARY_KIND_OPTIONS,
  baht,
  fullDate,
  groupRatesSummary,
  isStalePayPlan,
  parseBahtToSatang,
  payErrorText,
  planChangeSummary,
  salaryEffectiveSince,
  salaryText,
  satangToInput,
} from "./staff-pay-copy";

type PlanToken = {
  latestRowId: Id<"staffPayPlans"> | null;
  cancellations: number;
};

type OpenField = "level" | "group" | "salary" | "floor" | "started" | null;

type FieldDraft =
  | { kind: "level"; levelId: string | null; effectiveFrom: string; reason: string; token: PlanToken; error: string | null }
  | { kind: "group"; group: PlanGroup; effectiveFrom: string; reason: string; token: PlanToken; error: string | null }
  | {
      kind: "salary";
      salaryKind: Salary["kind"];
      amountText: string;
      effectiveFrom: string;
      reason: string;
      writtenConsent: boolean;
      token: PlanToken;
      error: string | null;
    }
  | {
      kind: "floor";
      enabled: boolean;
      amountText: string;
      effectiveFrom: string;
      reason: string;
      token: PlanToken;
      error: string | null;
    }
  | { kind: "started"; hireDate: string; error: string | null };

type CancelScheduledState = {
  rowId: Id<"staffPayPlans">;
  reason: string;
  error: string | null;
  busy: boolean;
};

const NO_LEVEL_VALUE = "__none__";
const FOLLOW_LEVEL_VALUE = "__follow__";
const DEFAULT_FLOOR_BAHT = "12000";

function samePlanToken(a: PlanToken, b: PlanToken): boolean {
  return a.latestRowId === b.latestRowId && a.cancellations === b.cancellations;
}

/** Staff profile Pay plan section (owner only): level, commission group, salary, guaranteed minimum, hire date and scheduled changes. */
export function ProfilePayPlan({ staffId }: { staffId: Id<"staff"> }) {
  return <ProfilePayPlanBody key={staffId} staffId={staffId} />;
}

function ProfilePayPlanBody({ staffId }: { staffId: Id<"staff"> }) {
  const planData = useQuery(api.services.pay.plans.forStaff, { staffId });
  const programmeData = useQuery(api.services.pay.programme.current, {});
  const setPlan = useMutation(api.services.pay.plans.set);
  const cancelScheduled = useMutation(api.services.pay.plans.cancelScheduled);
  const setHireDate = useMutation(api.services.pay.plans.setHireDate);

  const today = resortTodayIso();
  const nextFirst = firstOfNextMonth(today);
  const maxStart = addDays(today, 365);

  const [openField, setOpenField] = useState<OpenField>(null);
  const [draft, setDraft] = useState<FieldDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [staleSave, setStaleSave] = useState(false);
  const [cancelState, setCancelState] = useState<CancelScheduledState | null>(null);

  const draftDirty = Boolean(
    draft &&
      planData &&
      programmeData?.enabled &&
      (draft.kind === "started"
        ? draft.hireDate !== planData.staff.hireDate
        : Boolean(draft.reason.trim()) ||
          (() => {
            const atStart = foldPlan(planData.rows, draft.effectiveFrom);
            if (draft.kind === "level") return draft.levelId !== atStart.levelId;
            if (draft.kind === "group") return !sameValue(draft.group, atStart.group);
            if (draft.kind === "salary") {
              const amount = draft.salaryKind === "none" ? 0 : parseBahtToSatang(draft.amountText);
              return amount === null || !sameValue({ kind: draft.salaryKind, amount }, atStart.salary);
            }
            const floor = draft.enabled ? parseBahtToSatang(draft.amountText) : null;
            return floor !== atStart.floor;
          })()),
  );
  const { confirmDiscard } = useUnsavedGuard(draftDirty);
  useUnsavedGuard(Boolean(cancelState?.reason.trim()));

  if (planData === undefined || programmeData === undefined) {
    return <Spinner label="Loading pay plan" />;
  }
  if (!planData || !programmeData.enabled) {
    return null;
  }

  const { staff, current, rows, scheduled } = planData;
  const programme = programmeData.programme;
  const serverToken: PlanToken = {
    latestRowId: current.latestRowId,
    cancellations: current.cancellations,
  };
  const isFirstPlan = !rows.some((row) => row.status === "active");
  const earliestStart = isFirstPlan ? `${monthOf(today)}-01` : today;

  const isStale = Boolean(
    staleSave || (draft && "token" in draft && !samePlanToken(draft.token, serverToken)),
  );

  const currentLevel = current.levelId ? programme.levels.find((l) => l.id === current.levelId) ?? null : null;
  const resolvedGroup = programme.groups.find((g) => g.id === current.groupId) ?? null;
  const salarySince = salaryEffectiveSince(rows, today);

  const scheduledFor = (field: keyof PlanChange) =>
    scheduled.find((row) => row.change[field] !== undefined) ?? null;

  function closeEditor() {
    setOpenField(null);
    setDraft(null);
    setStaleSave(false);
  }

  async function openRow(field: Exclude<OpenField, null>, reload = false) {
    if (saving || (!reload && draft && !(await confirmDiscard()))) return;
    if (!reload && openField === field) {
      closeEditor();
      return;
    }
    setStaleSave(false);
    setOpenField(field);
    if (field === "level") {
      setDraft({
        kind: "level",
        levelId: current.levelId,
        effectiveFrom: nextFirst,
        reason: "",
        token: serverToken,
        error: null,
      });
    } else if (field === "group") {
      setDraft({
        kind: "group",
        group: current.followsLevel ? { follow: "level" } : { groupId: current.groupId },
        effectiveFrom: nextFirst,
        reason: "",
        token: serverToken,
        error: null,
      });
    } else if (field === "salary") {
      setDraft({
        kind: "salary",
        salaryKind: current.salary.kind,
        amountText: current.salary.kind === "none" ? "" : satangToInput(current.salary.amount),
        effectiveFrom: nextFirst,
        reason: "",
        writtenConsent: false,
        token: serverToken,
        error: null,
      });
    } else if (field === "floor") {
      setDraft({
        kind: "floor",
        enabled: current.floor !== null,
        amountText: current.floor !== null ? satangToInput(current.floor) : DEFAULT_FLOOR_BAHT,
        effectiveFrom: nextFirst,
        reason: "",
        token: serverToken,
        error: null,
      });
    } else {
      setDraft({
        kind: "started",
        hireDate: staff.hireDate,
        error: null,
      });
    }
  }

  async function handleFloorSwitch(nextEnabled: boolean) {
    if (saving || (draft && draft.kind !== "floor" && !(await confirmDiscard()))) return;
    if (draft?.kind === "floor") {
      setDraft({ ...draft, enabled: nextEnabled, error: null });
      return;
    }
    setStaleSave(false);
    setOpenField("floor");
    setDraft({
      kind: "floor",
      enabled: nextEnabled,
      amountText: current.floor !== null ? satangToInput(current.floor) : DEFAULT_FLOOR_BAHT,
      effectiveFrom: nextFirst,
      reason: "",
      token: serverToken,
      error: null,
    });
  }

  function buildChange(activeDraft: Exclude<FieldDraft, { kind: "started" }>): {
    change: PlanChange | null;
    problem: string | null;
    dirty: boolean;
    needsConsent: boolean;
  } {
    const atStart = foldPlan(rows, activeDraft.effectiveFrom);
    if (activeDraft.kind === "level") {
      const dirty = activeDraft.levelId !== atStart.levelId;
      const change: PlanChange = { levelId: activeDraft.levelId };
      const problem = dirty ? (planChangeProblems(change, programme)[0] ?? null) : null;
      return { change, problem, dirty, needsConsent: false };
    }
    if (activeDraft.kind === "group") {
      const dirty = !sameValue(activeDraft.group, atStart.group);
      const change: PlanChange = { group: activeDraft.group };
      const problem = dirty ? (planChangeProblems(change, programme)[0] ?? null) : null;
      return { change, problem, dirty, needsConsent: false };
    }
    if (activeDraft.kind === "salary") {
      const amount = activeDraft.salaryKind === "none" ? 0 : parseBahtToSatang(activeDraft.amountText);
      if (activeDraft.salaryKind !== "none" && (amount === null || amount <= 0)) {
        return {
          change: null,
          problem: "Enter a valid salary amount.",
          dirty: true,
          needsConsent: false,
        };
      }
      const salary: Salary = { kind: activeDraft.salaryKind, amount: amount ?? 0 };
      const dirty = !sameValue(salary, atStart.salary);
      const change: PlanChange = { salary };
      const problem = dirty ? (planChangeProblems(change, programme)[0] ?? null) : null;
      const needsConsent = dirty && isSalaryLower(atStart.salary, salary);
      return { change, problem, dirty, needsConsent };
    }
    // floor
    let floor: number | null = null;
    if (activeDraft.enabled) {
      const parsed = parseBahtToSatang(activeDraft.amountText);
      if (parsed === null || parsed < 100) {
        return {
          change: null,
          problem: "A guaranteed minimum is ฿1–200,000 a month, or none.",
          dirty: true,
          needsConsent: false,
        };
      }
      floor = parsed;
    }
    const dirty = floor !== atStart.floor;
    const change: PlanChange = { floor };
    const problem = dirty ? (planChangeProblems(change, programme)[0] ?? null) : null;
    return { change, problem, dirty, needsConsent: false };
  }

  async function savePlanField() {
    if (!draft || draft.kind === "started") return;
    const { change, problem, dirty, needsConsent } = buildChange(draft);
    if (!dirty || !change) {
      setDraft({ ...draft, error: problem ?? "Make a change before saving." });
      return;
    }
    if (problem) {
      setDraft({ ...draft, error: problem });
      return;
    }
    const reason = draft.reason.trim();
    if (!reason) {
      setDraft({ ...draft, error: "Add a reason before saving." });
      return;
    }
    if (needsConsent && (draft.kind !== "salary" || !draft.writtenConsent)) {
      setDraft({ ...draft, error: "Confirm that the employee agreed to this in writing." });
      return;
    }
    setSaving(true);
    try {
      await setPlan({
        staffId,
        expectedLatestRowId: draft.token.latestRowId,
        expectedCancellations: draft.token.cancellations,
        change,
        effectiveFrom: draft.effectiveFrom,
        reason,
        ...(needsConsent ? { writtenConsent: true } : {}),
      });
      closeEditor();
    } catch (err) {
      if (isStalePayPlan(err)) setStaleSave(true);
      setDraft((prev) => (prev ? { ...prev, error: payErrorText(err) } : null));
    } finally {
      setSaving(false);
    }
  }

  async function saveHireDate() {
    if (!draft || draft.kind !== "started") return;
    const problem = hireDateProblem(draft.hireDate, today);
    if (problem) {
      setDraft({ ...draft, error: problem });
      return;
    }
    setSaving(true);
    try {
      await setHireDate({ staffId, hireDate: draft.hireDate });
      closeEditor();
    } catch (err) {
      setDraft((prev) => (prev && prev.kind === "started" ? { ...prev, error: payErrorText(err) } : prev));
    } finally {
      setSaving(false);
    }
  }

  async function confirmCancelScheduled() {
    if (!cancelState) return;
    const reason = cancelState.reason.trim();
    if (!reason) {
      setCancelState({ ...cancelState, error: "Add a reason for cancelling." });
      return;
    }
    setCancelState({ ...cancelState, busy: true, error: null });
    try {
      await cancelScheduled({ rowId: cancelState.rowId, reason });
      setCancelState(null);
    } catch (err) {
      setCancelState((prev) => (prev ? { ...prev, busy: false, error: payErrorText(err) } : null));
    }
  }

  const levelScheduled = scheduledFor("levelId");
  const groupScheduled = scheduledFor("group");
  const salaryScheduled = scheduledFor("salary");
  const floorScheduled = scheduledFor("floor");

  const salaryMeta = salaryScheduled ? (
    <StatusBadge plain tone="info" label={`Starts ${fullDate(salaryScheduled.effectiveFrom)}`} />
  ) : currentLevel ? (
    current.salary.kind === "monthly" && current.salary.amount === currentLevel.salary ? (
      <span className="text-xs text-muted-foreground">Level default</span>
    ) : (
      <span className="text-xs text-muted-foreground">Level default {baht(currentLevel.salary)}</span>
    )
  ) : null;

  const groupSubtitle = current.followsLevel
    ? `Follows level (${current.levelName ?? "No level"})${resolvedGroup ? ` · ${groupRatesSummary(resolvedGroup)}` : ""}`
    : `${current.groupName ?? current.groupId}${resolvedGroup ? ` · ${groupRatesSummary(resolvedGroup)}` : ""}`;

  const floorSwitchChecked = draft?.kind === "floor" ? draft.enabled : current.floor !== null;

  return (
    <section className="grid gap-4" aria-label="Pay plan">
      <div className="grid gap-2">
        <h3 className="text-sm font-semibold">Pay plan</h3>
        <ul className={LIST}>
          <Row
            open={openField === "level"}
            onClick={() => void openRow("level")}
            title="Level"
            subtitle={current.levelName ?? "No level"}
            meta={
              levelScheduled ? (
                <StatusBadge plain tone="info" label={`Starts ${fullDate(levelScheduled.effectiveFrom)}`} />
              ) : currentLevel ? (
                <span className="text-xs text-muted-foreground">Level default</span>
              ) : null
            }
            detail={
              draft?.kind === "level" ? (
                (() => {
                  const evalResult = buildChange(draft);
                  return (
                    <PayPlanEditor
                      id="level"
                      effectiveFrom={draft.effectiveFrom}
                      minDate={earliestStart}
                      maxDate={maxStart}
                      isFirstPlan={isFirstPlan}
                      onEffectiveFromChange={(effectiveFrom) => setDraft({ ...draft, effectiveFrom, error: null })}
                      reason={draft.reason}
                      onReasonChange={(reason) => setDraft({ ...draft, reason, error: null })}
                      stale={isStale}
                      onReload={() => void openRow("level", true)}
                      error={draft.error ?? evalResult.problem}
                      saving={saving}
                      canSave={evalResult.dirty && !evalResult.problem && Boolean(draft.reason.trim())}
                      onSave={() => void savePlanField()}
                      onCancel={closeEditor}
                    >
                      <div className="grid max-w-xs content-start gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Level</span>
                        <SelectField
                          aria-label="Staff level"
                          value={draft.levelId ?? NO_LEVEL_VALUE}
                          onValueChange={(value) =>
                            setDraft({ ...draft, levelId: value === NO_LEVEL_VALUE ? null : value, error: null })
                          }
                          options={[
                            { value: NO_LEVEL_VALUE, label: "No level" },
                            ...programme.levels.map((l) => ({ value: l.id, label: l.name })),
                          ]}
                        />
                      </div>
                    </PayPlanEditor>
                  );
                })()
              ) : undefined
            }
          />

          <Row
            open={openField === "group"}
            onClick={() => void openRow("group")}
            title="Commission group"
            subtitle={groupSubtitle}
            meta={
              groupScheduled ? (
                <StatusBadge plain tone="info" label={`Starts ${fullDate(groupScheduled.effectiveFrom)}`} />
              ) : current.followsLevel ? (
                <span className="text-xs text-muted-foreground">Level default</span>
              ) : null
            }
            detail={
              draft?.kind === "group" ? (
                (() => {
                  const evalResult = buildChange(draft);
                  const selectedValue = "follow" in draft.group ? FOLLOW_LEVEL_VALUE : draft.group.groupId;
                  return (
                    <PayPlanEditor
                      id="group"
                      effectiveFrom={draft.effectiveFrom}
                      minDate={earliestStart}
                      maxDate={maxStart}
                      isFirstPlan={isFirstPlan}
                      onEffectiveFromChange={(effectiveFrom) => setDraft({ ...draft, effectiveFrom, error: null })}
                      reason={draft.reason}
                      onReasonChange={(reason) => setDraft({ ...draft, reason, error: null })}
                      stale={isStale}
                      onReload={() => void openRow("group", true)}
                      error={draft.error ?? evalResult.problem}
                      saving={saving}
                      canSave={evalResult.dirty && !evalResult.problem && Boolean(draft.reason.trim())}
                      onSave={() => void savePlanField()}
                      onCancel={closeEditor}
                    >
                      <div className="grid max-w-xs content-start gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Commission group</span>
                        <SelectField
                          aria-label="Commission group"
                          value={selectedValue}
                          onValueChange={(value) =>
                            setDraft({
                              ...draft,
                              group: value === FOLLOW_LEVEL_VALUE ? { follow: "level" } : { groupId: value },
                              error: null,
                            })
                          }
                          options={[
                            {
                              value: FOLLOW_LEVEL_VALUE,
                              label: `Follows level${current.levelName ? ` (${current.levelName})` : ""}`,
                            },
                            ...programme.groups.map((g) => ({ value: g.id, label: g.name })),
                          ]}
                        />
                      </div>
                    </PayPlanEditor>
                  );
                })()
              ) : undefined
            }
          />

          <Row
            open={openField === "salary"}
            onClick={() => void openRow("salary")}
            title="Salary"
            subtitle={
              salarySince && current.salary.kind !== "none"
                ? `${salaryText(current.salary)} · since ${fullDate(salarySince)}`
                : salaryText(current.salary)
            }
            meta={salaryMeta}
            detail={
              draft?.kind === "salary" ? (
                (() => {
                  const evalResult = buildChange(draft);
                  return (
                    <PayPlanEditor
                      id="salary"
                      effectiveFrom={draft.effectiveFrom}
                      minDate={earliestStart}
                      maxDate={maxStart}
                      isFirstPlan={isFirstPlan}
                      onEffectiveFromChange={(effectiveFrom) => setDraft({ ...draft, effectiveFrom, writtenConsent: false, error: null })}
                      reason={draft.reason}
                      onReasonChange={(reason) => setDraft({ ...draft, reason, error: null })}
                      needsConsent={evalResult.needsConsent}
                      writtenConsent={draft.writtenConsent}
                      onWrittenConsentChange={(writtenConsent) => setDraft({ ...draft, writtenConsent, error: null })}
                      stale={isStale}
                      onReload={() => void openRow("salary", true)}
                      error={draft.error ?? evalResult.problem}
                      saving={saving}
                      canSave={
                        evalResult.dirty &&
                        !evalResult.problem &&
                        Boolean(draft.reason.trim()) &&
                        (!evalResult.needsConsent || draft.writtenConsent)
                      }
                      onSave={() => void savePlanField()}
                      onCancel={closeEditor}
                    >
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="grid content-start gap-1.5">
                          <span className="text-xs font-medium text-muted-foreground">Pay basis</span>
                          <ToggleGroup<Salary["kind"]>
                            variant="segmented"
                            tone="subtle"
                            sizing="fit"
                            value={draft.salaryKind}
                            onValueChange={(salaryKind) =>
                              setDraft({
                                ...draft,
                                salaryKind,
                                amountText: salaryKind === "none" ? "" : draft.amountText || "15000",
                                writtenConsent: false,
                                error: null,
                              })
                            }
                            aria-label="Salary basis"
                          >
                            {SALARY_KIND_OPTIONS.map((opt) => (
                              <ToggleGroupItem key={opt.value} value={opt.value}>{opt.label}</ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                        </div>

                        {draft.salaryKind !== "none" ? (
                          <div className="grid content-start gap-1.5">
                            <label htmlFor="plan-salary-amount" className="text-xs font-medium text-muted-foreground">
                              Amount (฿)
                            </label>
                            <Input
                              id="plan-salary-amount"
                              inputMode="decimal"
                              placeholder="15000"
                              value={draft.amountText}
                              onChange={(event) => setDraft({ ...draft, amountText: event.target.value, writtenConsent: false, error: null })}
                            />
                          </div>
                        ) : null}
                      </div>
                    </PayPlanEditor>
                  );
                })()
              ) : undefined
            }
          />

          <Row
            open={openField === "floor"}
            onClick={() => void openRow("floor")}
            title="Guaranteed minimum"
            subtitle={current.floor !== null ? `Topped up to ${baht(current.floor)} if the month is lower` : "Off"}
            meta={
              floorScheduled ? <StatusBadge plain tone="info" label={`Starts ${fullDate(floorScheduled.effectiveFrom)}`} /> : null
            }
            trailing={
              <>
                <InfoTip label="About the guaranteed minimum">
                  If commission plus salary is below the floor, the month’s pay is topped up to it. Common for new therapists.
                </InfoTip>
                <Switch
                  checked={floorSwitchChecked}
                  onCheckedChange={(next) => void handleFloorSwitch(next)}
                  aria-label="Guaranteed minimum"
                />
              </>
            }
            detail={
              draft?.kind === "floor" ? (
                (() => {
                  const evalResult = buildChange(draft);
                  return (
                    <PayPlanEditor
                      id="floor"
                      effectiveFrom={draft.effectiveFrom}
                      minDate={earliestStart}
                      maxDate={maxStart}
                      isFirstPlan={isFirstPlan}
                      onEffectiveFromChange={(effectiveFrom) => setDraft({ ...draft, effectiveFrom, error: null })}
                      reason={draft.reason}
                      onReasonChange={(reason) => setDraft({ ...draft, reason, error: null })}
                      stale={isStale}
                      onReload={() => void openRow("floor", true)}
                      error={draft.error ?? evalResult.problem}
                      saving={saving}
                      canSave={evalResult.dirty && !evalResult.problem && Boolean(draft.reason.trim())}
                      onSave={() => void savePlanField()}
                      onCancel={closeEditor}
                    >
                      {draft.enabled ? (
                        <div className="grid max-w-xs content-start gap-1.5">
                          <label htmlFor="plan-floor-amount" className="text-xs font-medium text-muted-foreground">
                            Monthly minimum (฿)
                          </label>
                          <Input
                            id="plan-floor-amount"
                            inputMode="decimal"
                            placeholder="12000"
                            value={draft.amountText}
                            onChange={(event) => setDraft({ ...draft, amountText: event.target.value, error: null })}
                          />
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          Turn off the guaranteed minimum from the chosen start date.
                        </p>
                      )}
                    </PayPlanEditor>
                  );
                })()
              ) : undefined
            }
          />

          <Row
            open={openField === "started"}
            onClick={() => void openRow("started")}
            title="Started"
            subtitle={fullDate(staff.hireDate)}
            detail={
              draft?.kind === "started" ? (
                <div className="grid gap-3 py-3">
                  <div className="grid max-w-xs content-start gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">Start date (hire date)</span>
                    <DatePicker
                      size="sm"
                      aria-label="Hire date"
                      value={draft.hireDate}
                      min="1990-01-01"
                      max={today}
                      onValueChange={(hireDate) => setDraft({ ...draft, hireDate, error: null })}
                    />
                  </div>
                  {draft.error ? <p role="alert" className="text-sm text-destructive">{draft.error}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={saving || draft.hireDate === staff.hireDate || !draft.hireDate}
                      onClick={() => void saveHireDate()}
                    >
                      {saving ? "Saving…" : "Save"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={closeEditor}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : undefined
            }
          />
        </ul>
      </div>

      {scheduled.length > 0 ? (
        <div className="grid gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <CalendarClock aria-hidden className="size-4" />
            Scheduled changes
          </h4>
          <ul className={LIST} aria-label="Scheduled plan changes">
            {scheduled.map((row) => {
              const cancelling = cancelState?.rowId === row.rowId ? cancelState : null;
              return (
                <Row
                  key={row.rowId}
                  open={Boolean(cancelling)}
                  onClick={() => {
                    if (cancelState?.busy) return;
                    setCancelState((prev) =>
                      prev?.rowId === row.rowId
                        ? null
                        : { rowId: row.rowId, reason: "", error: null, busy: false },
                    );
                  }}
                  title={`Starts ${fullDate(row.effectiveFrom)}`}
                  subtitle={`${planChangeSummary(row.change, programme)} · ${row.reason}`}
                  trailing={
                    !cancelling ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setCancelState({ rowId: row.rowId, reason: "", error: null, busy: false })
                        }
                      >
                        Cancel
                      </Button>
                    ) : undefined
                  }
                  detail={
                    cancelling ? (
                      <div className="grid gap-3 py-3">
                        <ReasonField
                          compact
                          id={`cancel-plan-reason-${row.rowId}`}
                          label="Reason for cancelling"
                          value={cancelling.reason}
                          chips={CANCEL_PLAN_CHIPS}
                          maxLength={300}
                          error={cancelling.error}
                          onChange={(reason) => setCancelState({ ...cancelling, reason, error: null })}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={cancelling.busy || !cancelling.reason.trim()}
                            onClick={() => void confirmCancelScheduled()}
                          >
                            {cancelling.busy ? "Cancelling…" : "Cancel change"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={cancelling.busy}
                            onClick={() => setCancelState(null)}
                          >
                            Keep
                          </Button>
                        </div>
                      </div>
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
