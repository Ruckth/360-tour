import { useRef, useState } from "react";
import { AlertTriangle, Check, UserRoundCheck } from "lucide-react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { METRIC_META, rateText, type MetricId } from "convex/shared/staffPay/programme";
import { firstNameOf, fullMonthName } from "convex/shared/staffPay/rules";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { HoldButton, PLAIN_CONFIRM_TONE, ignoreKeyRepeat, useCatchFocus } from "@/components/ui/hold-button";
import { Row } from "@/components/ui/layout/row";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { ReasonField } from "@/components/ui/reason-field";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { metricText } from "@/lib/staff-pay/format";
import { formatMoney } from "@/shared/format";
import { formatDate } from "@/shared/format/dates";
import { LevelMedal } from "./LevelMedal";

type PendingQueryResult = FunctionReturnType<typeof api.services.pay.levels.pending>;
export type PendingPayRequestItem = PendingQueryResult extends infer Result
  ? Result extends { enabled: true; requests: (infer Item)[] }
    ? Item
    : never
  : never;

const LIST = "divide-y divide-border overflow-hidden rounded-lg border border-border bg-background";
const SALARY_STEP = 50_000; // ฿500 in satang
const SALARY_MAX = 100_000_000; // ฿1,000,000 in satang
const DECLINE_CHIPS = ["Keep current plan", "Wait another month", "Discussed with therapist"] as const;

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object" && "message" in data && typeof (data as { message?: unknown }).message === "string") {
      return (data as { message: string }).message;
    }
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

function monthValuesText(values: Record<string, number>, ruleMetrics: readonly MetricId[], conservative = false): string {
  const keys = ruleMetrics.length > 0
    ? ruleMetrics
    : (Object.keys(values) as MetricId[]).filter((key) => key in METRIC_META);
  const parts: string[] = [];
  for (const metric of keys) {
    const meta = METRIC_META[metric];
    if (!meta) continue;
    const value = values[metric];
    if (value === undefined) continue;
    const round = conservative ? (metric === "lateCancels" ? "up" : "down") : "nearest";
    parts.push(`${meta.label} ${metricText(meta.unit, value, round)}`);
  }
  return parts.join(" · ");
}

function groupRatesSummary(rates: PendingPayRequestItem["group"]["to"]["rates"]): string {
  const parts: string[] = [];
  if (rates.service.kind !== "none") parts.push(`services ${rateText(rates.service)}`);
  if (rates.session.kind !== "none") parts.push(`sessions ${rateText(rates.session)}`);
  if (rates.product.kind !== "none") parts.push(`products ${rateText(rates.product)}`);
  if (rates.package.kind !== "none") parts.push(`packages ${rateText(rates.package)}`);
  if (rates.stayAddon.kind !== "none") parts.push(`stay add-ons ${rateText(rates.stayAddon)}`);
  return parts.slice(0, 2).join(" · ");
}

type ApproveLevelSheetProps = {
  item: PendingPayRequestItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApproved: (result: {
    item: PendingPayRequestItem;
    effectiveFrom: string;
    salary: number | null;
    salaryChanged: boolean;
  }) => void;
  onDeclined: (item: PendingPayRequestItem) => void;
};

export function ApproveLevelSheet(props: ApproveLevelSheetProps) {
  if (!props.item) return null;
  return (
    <ApproveLevelSheetBody
      key={`${props.item.request._id}:${props.open ? "open" : "closed"}`}
      {...props}
      item={props.item}
    />
  );
}

function ApproveLevelSheetBody({
  item,
  open,
  onOpenChange,
  onApproved,
  onDeclined,
}: Omit<ApproveLevelSheetProps, "item"> & { item: PendingPayRequestItem }) {
  const approve = useMutation(api.services.pay.levels.approve);
  const decline = useMutation(api.services.pay.levels.decline);

  const isStepDown = item.request.kind === "step_down";
  const currentSalary = !isStepDown && item.request.salary !== null
    ? Math.max(item.request.salary.current, item.liveSalary ?? 0)
    : 0;
  const initialSalary = !isStepDown && item.request.salary !== null
    ? Math.max(currentSalary, item.request.salary.suggested)
    : 0;
  const defaultReason = isStepDown
    ? `Below ${item.fromLevel.name} keep bar: ${item.monthsShortText}`
    : `Rule met: ${item.monthsShortText}`;

  const [salary, setSalary] = useState(initialSalary);
  const [reason, setReason] = useState(defaultReason);
  const [approveReasonError, setApproveReasonError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [declineError, setDeclineError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submittingRef = useRef(false);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const declineButtonRef = useRef<HTMLButtonElement>(null);

  useCatchFocus(confirmButtonRef, confirming && !declining);
  useCatchFocus(declineButtonRef, declining);

  const effectiveSalary = Math.max(salary, currentSalary);
  const name = firstNameOf(item.staff.name);
  const levelDate = item.request.applied ? item.request.effectiveFrom : item.startDate;
  const startShort = formatDate(levelDate, { style: "short" });
  const startMedium = formatDate(levelDate, { style: "medium" });
  const monthCount = item.request.months.length;
  const monthsPhrase = monthCount === 1 ? "1 month" : `${monthCount} months running`;
  const hasSalary = !isStepDown && item.request.salary !== null;
  const rateSummary = groupRatesSummary(item.group.to.rates);
  const approveChips = isStepDown
    ? [defaultReason, "Quiet season", "Agreed with therapist"]
    : [defaultReason, "Yearly review", "Matched an offer"];

  async function handleApprove(): Promise<boolean> {
    if (submittingRef.current) return false;
    const trimmed = reason.trim();
    if (!trimmed) {
      setApproveReasonError("Give a reason.");
      return false;
    }
    submittingRef.current = true;
    setBusy(true);
    setError("");
    setApproveReasonError("");
    try {
      const result = await approve({
        requestId: item.request._id,
        ...(hasSalary ? { salary: effectiveSalary } : {}),
        reason: trimmed,
      });
      onOpenChange(false);
      onApproved({
        item,
        effectiveFrom: result.effectiveFrom,
        salary: result.salary,
        salaryChanged: result.salaryChanged,
      });
      return true;
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't approve this request. Try again."));
      return false;
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  async function handleDecline() {
    if (submittingRef.current) return;
    const trimmed = declineReason.trim();
    if (!trimmed) {
      setDeclineError("Give a reason to decline.");
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    setError("");
    setDeclineError("");
    try {
      await decline({ requestId: item.request._id, reason: trimmed });
      onOpenChange(false);
      onDeclined(item);
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't decline this request. Try again."));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  const holdLabel = isStepDown
    ? `Hold to step down to ${item.toLevel.name}`
    : `Hold to approve ${item.toLevel.name}`;
  const doneLabel = isStepDown ? "Stepped down" : "Approved";

  const footnote = isStepDown
    ? "Nothing changes until you approve. Salary is never lowered."
    : item.request.applied && hasSalary
      ? levelDate !== item.startDate
        ? `The level change took effect on ${startMedium}. A raise approved now starts on ${formatDate(item.startDate, { style: "medium" })}.`
        : item.group.follows
        ? `If you wait, the commission group still moves on ${startShort}. The salary stays at ${formatMoney(currentSalary)} until you decide.`
        : `If you wait, ${name} still moves to ${item.toLevel.name} on ${startShort}. The salary stays at ${formatMoney(currentSalary)} until you decide.`
      : hasSalary
        ? `Nothing changes until you approve. The salary stays at ${formatMoney(currentSalary)} until you decide.`
        : "Nothing changes until you approve.";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        header={
          <SheetTitle>
            {isStepDown ? `${name} is below ${item.fromLevel.name}` : `${name} reached ${item.toLevel.name}`}
          </SheetTitle>
        }
        className="w-96"
      >
        <SheetDescription>
          {item.fromLevel.name} → {item.toLevel.name}, from {startMedium}.{" "}
          {isStepDown ? `Below the keep bar ${monthsPhrase}.` : `The rule was met ${monthsPhrase}.`}
        </SheetDescription>

        <ul
          aria-label={isStepDown ? "Months below the keep bar" : "Months that met the rule"}
          className="grid gap-1.5"
        >
          {item.request.months.map((entry) => (
            <li key={entry.month} className="flex items-start gap-2 text-sm">
              <span
                aria-hidden
                className={
                  entry.met
                    ? "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-emerald-600 text-white"
                    : "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-amber-600 text-white"
                }
              >
                {entry.met ? <Check className="size-3" /> : <AlertTriangle className="size-2.5" />}
              </span>
              <span className="grid">
                <span className="font-medium">{fullMonthName(entry.month)}</span>
                <span className="text-xs text-muted-foreground">
                  {monthValuesText(entry.values, item.ruleMetrics, !entry.met)}
                </span>
              </span>
            </li>
          ))}
        </ul>

        <ul className={LIST}>
          <Row
            onClick={() => {}}
            disabled
            leading={<LevelMedal level={item.toLevel} size="sm" />}
            title="Level"
            subtitle={`${item.fromLevel.name} → ${item.toLevel.name}`}
            meta={<span className="text-xs text-muted-foreground">{startShort}</span>}
          />
          <Row
            onClick={() => {}}
            disabled
            title="Commission group"
            subtitle={
              item.group.follows
                ? `${item.group.from.name} → ${item.group.to.name}${rateSummary ? ` · ${rateSummary}` : ""}`
                : `Stays ${item.group.from.name} (set for this person)`
            }
            meta={
              item.group.follows ? (
                <StatusBadge
                  tone={item.request.applied ? "success" : "info"}
                  label={item.request.applied ? "Automatic" : "On approval"}
                />
              ) : (
                <StatusBadge tone="muted" label="Unchanged" />
              )
            }
          />
          {hasSalary ? (
            <Row
              onClick={() => {}}
              disabled
              tone="warning"
              title="Salary"
              subtitle={`${formatMoney(currentSalary)} → ${formatMoney(effectiveSalary)} a month`}
              meta={<StatusBadge tone="warning" label="Needs you" />}
              controls={
                <QuantityStepper
                  value={effectiveSalary}
                  min={currentSalary}
                  max={SALARY_MAX}
                  step={SALARY_STEP}
                  formatValue={(value) => formatMoney(value)}
                  onChange={setSalary}
                  decreaseLabel="Lower new salary"
                  increaseLabel="Raise new salary"
                  minLimitMessage="Can't go below the current salary"
                  limitMessage="฿1,000,000 at most"
                  disabled={busy}
                />
              }
            />
          ) : null}
        </ul>

        {!declining ? (
          <>
            <ReasonField
              compact
              value={reason}
              onChange={(next) => {
                setReason(next);
                if (approveReasonError) setApproveReasonError("");
              }}
              chips={approveChips}
              label="Reason"
              id="approve-level-reason"
              maxLength={300}
              disabled={busy}
              error={approveReasonError || null}
            />

            <div className="grid gap-2">
              {confirming ? (
                <div className="grid gap-2" data-testid="approve-level-confirm">
                  <Button
                    ref={confirmButtonRef}
                    type="button"
                    variant="outline"
                    className={PLAIN_CONFIRM_TONE.calm}
                    disabled={!reason.trim() || busy}
                    onKeyDown={ignoreKeyRepeat}
                    onClick={() => void handleApprove()}
                  >
                    {isStepDown ? `Confirm step down to ${item.toLevel.name}` : `Confirm approve ${item.toLevel.name}`}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    Back to hold button
                  </Button>
                </div>
              ) : (
                <HoldButton
                  tone="calm"
                  label={
                    <>
                      <UserRoundCheck aria-hidden className="size-4" />
                      {holdLabel}
                    </>
                  }
                  doneLabel={doneLabel}
                  disabled={!reason.trim() || busy}
                  resetKey={`${item.request._id}:${effectiveSalary}:${reason}`}
                  copy={{
                    hint: "Press and hold for 1 second",
                    holding: isStepDown ? "Keep holding to step down" : "Keep holding to approve",
                    seconds: (seconds) => `${seconds} s`,
                    busy: "Saving…",
                    done: doneLabel,
                    fallback: "Use a confirm button instead",
                  }}
                  onConfirm={handleApprove}
                  onFallback={() => setConfirming(true)}
                />
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  disabled={busy}
                  onClick={() => onOpenChange(false)}
                >
                  Not now
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="flex-1"
                  disabled={busy}
                  onClick={() => {
                    setDeclining(true);
                    setDeclineError("");
                    setError("");
                  }}
                >
                  Decline
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{footnote}</p>
            </div>
          </>
        ) : (
          <div className="grid gap-3 border-t border-border pt-3" data-testid="decline-level-panel">
            <ReasonField
              compact
              value={declineReason}
              onChange={(next) => {
                setDeclineReason(next);
                if (declineError) setDeclineError("");
              }}
              chips={DECLINE_CHIPS}
              label="Reason to decline"
              id="decline-level-reason"
              maxLength={300}
              disabled={busy}
              error={declineError || null}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                ref={declineButtonRef}
                type="button"
                size="sm"
                variant="destructive"
                className="flex-1"
                disabled={busy}
                onClick={() => void handleDecline()}
              >
                Confirm decline
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="flex-1"
                disabled={busy}
                onClick={() => {
                  setDeclining(false);
                  setDeclineError("");
                  setError("");
                }}
              >
                Back
              </Button>
            </div>
          </div>
        )}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
