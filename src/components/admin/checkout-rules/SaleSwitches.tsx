import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { t } from "./checkout-rules-copy";
import { ReasonDialog } from "./ReasonDialog";
import { SALE_KINDS, SWITCH_STATES, switchRank, type RulesView, type SaleKind, type SwitchState } from "./use-checkout-rules";

const TONE: Record<SwitchState, Tone> = { off: "muted", managers: "info", everyone: "success" };
const HELP: Record<SwitchState, string> = { off: "switches.offHelp", managers: "switches.managersHelp", everyone: "switches.everyoneHelp" };

/**
 * The sale switches (Off · Managers only · Everyone, all Off by default), prepaid credit and memberships included. Lowering one is
 * instant and is rollback step 1. Owner only.
 */
export function SaleSwitches({ view, onSaved }: { view: RulesView; onSaved: (message: string) => void }) {
  const updateRules = useMutation(api.commerce.settings.updateRules);
  const [change, setChange] = useState<{ kind: SaleKind; to: SwitchState } | null>(null);
  const raising = change ? switchRank(change.to) > switchRank(view.switches[change.kind] ?? "off") : false;

  const anyOff = SALE_KINDS.some((kind) => (view.switches[kind] ?? "off") === "off");

  return (
    <Card role="region" aria-labelledby="rules-sell-title" className="grid gap-4 p-5 lg:p-6" data-testid="sale-switches">
      <header>
        <h3 id="rules-sell-title" className="text-[15px] font-semibold">{t("admin.saleSwitches")}</h3>
        <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{t("sell.intro")}</p>
        {anyOff ? <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{t("switches.offHelp")}</p> : null}
      </header>
      <ul className="-mx-5 -mb-5 divide-y divide-border border-t border-border lg:-mx-6 lg:-mb-6">
        {SALE_KINDS.map((kind) => {
          // Prepaid credit and memberships are newer than the stored rules: absent reads as Off.
          const state = view.switches[kind] ?? "off";
          const label = t(`kinds.${kind}`);
          return (
            <li key={kind} className="grid gap-2 px-5 py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-center md:gap-6 lg:px-6" data-testid={`switch-${kind}`}>
              <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold">
                {label}
                {view.canEdit ? null : <StatusBadge tone={TONE[state]} label={t(`switches.${state}`)} />}
              </p>
              {view.canEdit ? (
                <ToggleGroup<SwitchState>
                  aria-label={label}
                  value={state}
                  onValueChange={(to) => setChange({ kind, to })}
                  className="w-full"
                >
                  {/* Sized to their labels, then sharing the spare width: "Managers only" stays on one line. */}
                  {SWITCH_STATES.map((option) => (
                    <ToggleGroupItem key={option} value={option} className="min-h-11 flex-auto text-sm">
                      {t(`switches.${option}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              ) : null}
            </li>
          );
        })}
      </ul>
      {change ? (
        <ReasonDialog
          title={t("sell.title", { kind: t(`kinds.${change.kind}`), state: t(`switches.${change.to}`) })}
          description={raising ? t("sell.raiseHint", { state: t(`switches.${change.to}`), help: t(HELP[change.to]) }) : t("sell.lowerHint")}
          chips={raising ? [t("sell.reasons.rehearsal"), t("sell.reasons.goLive")] : [t("sell.reasons.stop"), t("sell.reasons.problem")]}
          initialReason={raising ? "" : t("sell.reasons.stop")}
          confirmLabel={t("sell.confirm", { state: t(`switches.${change.to}`) })}
          signature={`switch:${change.kind}:${change.to}:${view.revision}`}
          onSubmit={({ reason, clientKey }) => updateRules({ expectedRevision: view.revision, clientKey, reason, switches: { [change.kind]: change.to } })}
          onDone={() => { setChange(null); onSaved(t("sell.saved", { kind: t(`kinds.${change.kind}`), state: t(`switches.${change.to}`) })); }}
          onClose={() => setChange(null)}
        />
      ) : null}
    </Card>
  );
}
