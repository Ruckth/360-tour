import type { KeepRule, PayProgramme, UpRule } from "convex/shared/staffPay/programme";
import { Plus } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Spinner } from "@/components/ui/spinner";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { ChallengesSection } from "./ChallengesSection";
import { LevelMedal } from "./LevelMedal";
import { PayProgrammeFooter, PayTabBar } from "./PayProgrammeFooter";
import { RuleEditor } from "./RuleEditor";
import { StaffViewSection } from "./StaffViewSection";
import { LIST, defaultMetricCondition, levelName, plural, ruleSummary, slugId } from "./staff-pay-copy";
import { usePayProgramme } from "./use-pay-programme";

type Rule = UpRule | KeepRule;

/** Staff bookings › Pay › Level-up rules: up rules, keep rules, metric windows, monthly challenges and what staff see. */
export function PayRulesTab() {
  const pay = usePayProgramme();
  const [openId, setOpenId] = useState<string | null>(null);
  const [newRule, setNewRule] = useState<Rule | null>(null);
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  useUnsavedGuard(Boolean(newRule));

  if (pay.loading) {
    return <Spinner label="Loading level-up rules" />;
  }
  if (!pay.enabled || !pay.current || !pay.programme || !pay.token) {
    return null;
  }

  const activeCurrent = pay.current;
  const programme = pay.programme;
  const activeToken = pay.token;
  const stale = pay.isDraftStale(null);

  const upRules = programme.rules.filter((r): r is UpRule => r.kind === "up");
  const keepRules = programme.rules.filter((r): r is KeepRule => r.kind === "keep");

  const usedUpFrom = new Set(upRules.map((r) => r.fromLevelId));
  const nextUpFromIndex = programme.levels.findIndex(
    (level, idx) => idx < programme.levels.length - 1 && !usedUpFrom.has(level.id),
  );
  const canAddUpRule = nextUpFromIndex >= 0 && programme.rules.length < 30;

  const usedKeepFor = new Set(keepRules.map((r) => r.levelId));
  const nextKeepLevel = programme.levels.slice(1).find((level) => !usedKeepFor.has(level.id));
  const canAddKeepRule = Boolean(nextKeepLevel) && programme.rules.length < 30;

  function updateRuleInstant(ruleId: string, next: Rule, label: string) {
    setRuleError(null);
    void pay.commitInstant(
      (p) => ({
        ...p,
        rules: p.rules.map((r) => (r.id === ruleId ? next : r)),
      }),
      {
        key: `rule:${ruleId}`,
        what: label,
        onError: (msg) => setRuleError(msg),
      },
    );
  }

  function removeRule(ruleId: string, label: string) {
    setRuleError(null);
    void pay.commitInstant(
      (p) => ({
        ...p,
        rules: p.rules.filter((r) => r.id !== ruleId),
      }),
      { key: `rule-remove:${ruleId}`, what: label },
    ).then((ok) => {
      if (ok && openId === ruleId) setOpenId(null);
    });
  }

  function startAddingUpRule() {
    if (nextUpFromIndex < 0) return;
    const from = programme.levels[nextUpFromIndex]!;
    const to = programme.levels[nextUpFromIndex + 1]!;
    const id = slugId(
      `${from.id}-${to.id}`,
      programme.rules.map((r) => r.id),
    );
    setRuleError(null);
    setOpenId(null);
    setNewRule({
      id,
      kind: "up",
      fromLevelId: from.id,
      toLevelId: to.id,
      match: "all",
      months: 3,
      conditions: [defaultMetricCondition("serviceSales")],
      groupChange: "auto",
    });
  }

  function startAddingKeepRule() {
    if (!nextKeepLevel) return;
    const id = slugId(
      `keep-${nextKeepLevel.id}`,
      programme.rules.map((r) => r.id),
    );
    setRuleError(null);
    setOpenId(null);
    setNewRule({
      id,
      kind: "keep",
      levelId: nextKeepLevel.id,
      match: "all",
      graceMonths: 1,
      conditions: [defaultMetricCondition("serviceSales")],
    });
  }

  async function saveNewRule() {
    if (!newRule || savingRule) return;
    let err: string | null = null;
    setSavingRule(true);
    try {
      const ok = await pay.commitInstant(
        (p) => ({ ...p, rules: [...p.rules, newRule] }),
        {
          key: `rule-add:${newRule.id}`,
          what: "rule",
          onError: (msg) => {
            err = msg;
          },
        },
      );
      if (ok) {
        setOpenId(newRule.id);
        setNewRule(null);
        setRuleError(null);
      } else if (err) {
        setRuleError(err);
      }
    } finally {
      setSavingRule(false);
    }
  }

  function updateMetricWindow(patch: Partial<PayProgramme["metrics"]>, key: string, what: string) {
    void pay.commitInstant(
      (p) => ({ ...p, metrics: { ...p.metrics, ...patch } }),
      { key, what },
    );
  }

  function updateStaffView(patch: Partial<PayProgramme["staffView"]>, key: string, what: string) {
    void pay.commitInstant(
      (p) => ({ ...p, staffView: { ...p.staffView, ...patch } }),
      { key, what },
    );
  }

  async function handleReload() {
    await pay.reload();
    setNewRule(null);
    setRuleError(null);
  }

  return (
    <div className="grid max-w-4xl gap-6">
      <PayTabBar
        intro="Checked after the 3rd of every month against the months before. Refunded sales don’t count. A rule can move commission on its own; salary always waits for you."
        saveProps={pay.status.props}
        stale={stale}
        onReload={handleReload}
      />

      <section className="grid gap-3" aria-label="Level-up and keep rules">
        {programme.rules.length === 0 && !newRule ? (
          <p className="text-sm text-muted-foreground">
            {programme.levels.length < 2
              ? "Add at least two levels before creating a level-up rule."
              : "No rules yet. Add a level-up or keep rule to automate progression."}
          </p>
        ) : (
          <ul className={LIST}>
            {upRules.map((rule) => {
              const from = programme.levels.find((l) => l.id === rule.fromLevelId);
              const to = programme.levels.find((l) => l.id === rule.toLevelId);
              const title = `${levelName(programme, rule.fromLevelId)} → ${levelName(programme, rule.toLevelId)}`;
              return (
                <Row
                  key={rule.id}
                  open={openId === rule.id}
                  onClick={() => {
                    setRuleError(null);
                    setOpenId((prev) => (prev === rule.id ? null : rule.id));
                  }}
                  leading={
                    from && to ? (
                      <span className="flex items-center gap-0.5">
                        <LevelMedal level={from} size="sm" />
                        <LevelMedal level={to} size="sm" />
                      </span>
                    ) : undefined
                  }
                  title={title}
                  subtitle={ruleSummary(rule)}
                  meta={
                    <StatusBadge plain
                      tone={rule.groupChange === "auto" ? "success" : "info"}
                      label={rule.groupChange === "auto" ? "Commission automatic" : "Ask first"}
                    />
                  }
                  detail={
                    <RuleEditor
                      rule={rule}
                      programme={programme}
                      error={openId === rule.id ? ruleError : null}
                      onChange={(next) => updateRuleInstant(rule.id, next, `${title} rule`)}
                      onRemove={() => removeRule(rule.id, `${title} rule`)}
                    />
                  }
                />
              );
            })}

            {keepRules.map((rule) => {
              const title = `Keep ${levelName(programme, rule.levelId)}`;
              return (
                <Row
                  key={rule.id}
                  tone="warning"
                  open={openId === rule.id}
                  onClick={() => {
                    setRuleError(null);
                    setOpenId((prev) => (prev === rule.id ? null : rule.id));
                  }}
                  title={title}
                  subtitle={ruleSummary(rule)}
                  meta={<StatusBadge plain tone="muted" label="Step-down" />}
                  detail={
                    <RuleEditor
                      rule={rule}
                      programme={programme}
                      error={openId === rule.id ? ruleError : null}
                      onChange={(next) => updateRuleInstant(rule.id, next, `${title} rule`)}
                      onRemove={() => removeRule(rule.id, `${title} rule`)}
                    />
                  }
                />
              );
            })}

            {newRule ? (
              <li className="px-3 sm:px-4">
                <RuleEditor
                  rule={newRule}
                  programme={programme}
                  error={ruleError}
                  onChange={(next) => {
                    setRuleError(null);
                    setNewRule(next);
                  }}
                  footer={
                    <>
                      <Button type="button" size="sm" disabled={savingRule} onClick={() => void saveNewRule()}>
                        {savingRule ? "Saving…" : "Save rule"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={savingRule}
                        onClick={() => {
                          setNewRule(null);
                          setRuleError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </>
                  }
                />
              </li>
            ) : null}
          </ul>
        )}

        {!newRule ? (
          <div className="-ms-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={!canAddUpRule} onClick={startAddingUpRule}>
              <Plus aria-hidden className="size-4" />
              Add a level-up rule
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={!canAddKeepRule} onClick={startAddingKeepRule}>
              <Plus aria-hidden className="size-4" />
              Add a keep rule
            </Button>
          </div>
        ) : null}
      </section>

      <section className="grid gap-2" aria-label="Metric windows">
        <h3 className="text-sm font-semibold">Metric windows</h3>
        <ul className={LIST}>
          <Row
            onClick={() => {}}
            disabled
            title="Rebook window"
            subtitle={`Counts as a rebook if the same guest returns within ${plural(programme.metrics.rebookWindowDays, "day")}`}
            controls={
              <QuantityStepper
                value={programme.metrics.rebookWindowDays}
                min={14}
                max={180}
                step={1}
                formatValue={(v) => plural(v, "day")}
                onChange={(rebookWindowDays) =>
                  updateMetricWindow({ rebookWindowDays }, "metrics:rebookWindowDays", "rebook window")
                }
                decreaseLabel="Shorten rebook window"
                increaseLabel="Extend rebook window"
                limitMessage="180 days at most"
              />
            }
          />
          <Row
            onClick={() => {}}
            disabled
            title="Late cancel cutoff"
            subtitle={`Cancelling less than ${plural(programme.metrics.lateCancelHours, "hour")} before the start counts as a late cancel`}
            controls={
              <QuantityStepper
                value={programme.metrics.lateCancelHours}
                min={1}
                max={72}
                step={1}
                formatValue={(v) => plural(v, "hour")}
                onChange={(lateCancelHours) =>
                  updateMetricWindow({ lateCancelHours }, "metrics:lateCancelHours", "late cancel cutoff")
                }
                decreaseLabel="Shorten late cancel cutoff"
                increaseLabel="Extend late cancel cutoff"
                limitMessage="72 hours at most"
              />
            }
          />
        </ul>
      </section>

      <ChallengesSection
        programme={programme}
        token={activeToken}
        stale={stale}
        commitInstant={pay.commitInstant}
        commitMoney={pay.commitMoney}
      />

      <StaffViewSection staffView={programme.staffView} onSave={updateStaffView} />

      <PayProgrammeFooter current={activeCurrent} programme={programme} onCancelScheduled={pay.cancelScheduled} />
    </div>
  );
}
