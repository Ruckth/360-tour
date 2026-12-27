import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useServerTillId } from "@/components/checkout/pay-desk";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { t, when } from "./checkout-rules-copy";
import { ReasonDialog } from "./ReasonDialog";

type Till = FunctionReturnType<typeof api.commerce.tills.list>["tills"][number];

/** The devices that take payment, and taking a lost or replaced one out of use (commerce/tills). */
export function Tills({ onSaved }: { onSaved: (message: string) => void }) {
  const result = useQuery(api.commerce.tills.list, {});
  const retire = useMutation(api.commerce.tills.retire);
  const here = useServerTillId();
  const [retiring, setRetiring] = useState<Till | null>(null);
  return (
    <Card role="region" aria-labelledby="rules-tills-title" className="grid gap-4 p-5 lg:p-6" data-testid="checkout-tills">
      <header>
        <h3 id="rules-tills-title" className="text-[15px] font-semibold">{t("tills.title")}</h3>
        <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{t("tills.intro")}</p>
      </header>
      {!result ? <Spinner label={t("rules.loading")} className="size-5" /> : result.tills.length ? (
        <ul aria-labelledby="rules-tills-title" className="grid divide-y divide-border rounded-lg border border-border">
          {result.tills.map((till) => (
            <li key={till.tillId} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="font-medium">{till.label}</span>
              {till.tillId === here ? <StatusBadge tone="info" label={t("tills.thisDevice")} /> : null}
              <span className="min-w-0 flex-1 text-muted-foreground">{t("tills.since", { time: when(till.since) })}</span>
              {/* Never the till in use: retiring it can't be undone, and this browser could not take payment again. */}
              {till.tillId === here ? null : (
                <Button type="button" variant="outline" size="sm" className="h-11" aria-label={t("tills.retireTitle", { till: till.label })} onClick={() => setRetiring(till)}>
                  {t("tills.retire")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">{t("tills.none")}</p>}
      {result?.more ? <p className="text-xs text-muted-foreground">{t("tills.more")}</p> : null}
      {retiring ? (
        <ReasonDialog
          title={t("tills.retireTitle", { till: retiring.label })}
          description={t("tills.retireHint")}
          chips={[t("tills.retireReason")]}
          initialReason={t("tills.retireReason")}
          confirmLabel={t("tills.retire")}
          signature={`retire:${retiring.tillId}`}
          onSubmit={({ reason }) => retire({ tillId: retiring.tillId, reason })}
          onDone={() => { setRetiring(null); onSaved(t("tills.retired")); }}
          onClose={() => setRetiring(null)}
        />
      ) : null}
    </Card>
  );
}
