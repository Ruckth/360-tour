import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CostMethod } from "convex/shared/commerce/stockCost";
import { useTranslations } from "use-intl";
import { useState, type FormEvent } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Callout, EditorSheet, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CostMethodPicture } from "./CostMethodPicture";
import { createOperationKey, parseStockError } from "./stock-format";

/**
 * Before valuation starts: what it is, the two methods, and the owner's one-time choice. The method locks for the
 * whole company, so the owner confirms it once more before it is saved. Translated: this is the owner's decision.
 */
export function ValuationNotStarted({ branchId, isOwner, settingsRevision, onStarted }: {
  branchId: Id<"branches">; isOwner: boolean; settingsRevision: number; onStarted: (message: string) => void;
}) {
  const t = useTranslations("Commerce.stock.valuation");
  const [open, setOpen] = useState(false);
  return (
    <Card className="grid gap-4 p-5">
      <div className="grid gap-2 text-sm">
        <p>{t("intro")}</p>
        <p>{t("oneMethod")}</p>
      </div>
      {isOwner ? (
        <div>
          <Button type="button" onClick={() => setOpen(true)}>{t("startOpen")}</Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("ownerStarts")}</p>
      )}
      {open ? <StartSheet branchId={branchId} settingsRevision={settingsRevision} onClose={() => setOpen(false)} onStarted={onStarted} /> : null}
    </Card>
  );
}

function StartSheet({ branchId, settingsRevision, onClose, onStarted }: { branchId: Id<"branches">; settingsRevision: number; onClose: () => void; onStarted: (message: string) => void }) {
  const t = useTranslations("Commerce.stock.valuation");
  const start = useMutation(api.commerce.stockValuation.start);
  const confirm = useConfirm();
  const [key] = useState(() => createOperationKey("valuation-start"));
  // FIFO is the suggestion when the books have never reported stock; the owner still chooses.
  const [method, setMethod] = useState<CostMethod>("fifo");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const label = t(`methods.${method}`);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) {
      setError(t("start.reasonRequired"));
      return;
    }
    const locked = await confirm({
      title: t("start.confirmTitle", { method: label }),
      description: t("start.confirmBody"),
      confirmLabel: t("start.confirmLabel", { method: label }),
      cancelLabel: t("sheet.cancel"),
      destructive: true,
    });
    if (!locked) return;
    setSaving(true);
    setError("");
    try {
      await start({ method, reason: reason.trim(), settingsRevision, key });
      onStarted(t("start.started", { method: label }));
      onClose();
    } catch (cause) {
      setError(parseStockError(cause, t("start.failed")).message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      closeLabel={t("sheet.close")}
      header={
        <>
          <SheetTitle>{t("start.title")}</SheetTitle>
          <SheetDescription>{t("start.description")}</SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={onClose} saving={saving} error={error} submitLabel={t("start.submit", { method: label })}
        cancelLabel={t("sheet.cancel")} savingLabel={t("sheet.saving")}>
        <div className="grid gap-2">
          <span id="valuation-method-label" className="text-sm font-medium">{t("start.methodLabel")}</span>
          <ToggleGroup<CostMethod> aria-labelledby="valuation-method-label" value={method} onValueChange={setMethod} sizing="fit">
            <ToggleGroupItem value="fifo" className="min-h-11 text-sm">{t("start.fifoOption")}</ToggleGroupItem>
            <ToggleGroupItem value="average" className="min-h-11 text-sm">{t("methods.average")}</ToggleGroupItem>
          </ToggleGroup>
          <CostMethodPicture branchId={branchId} method={method} />
          {/* Each help text opens with its method's name, in the reader's language. */}
          <p className="text-sm text-muted-foreground">{t(`methodHelp.${method}`)}</p>
          {method === "fifo" ? <p className="text-sm text-muted-foreground">{t("start.fifoSuggested")}</p> : null}
        </div>
        <Callout tone="warning" title={t("start.lockTitle")}>{t("start.lockBody")}</Callout>
        <ReasonField
          id="valuation-start-reason" value={reason} onChange={setReason} maxLength={500}
          label={t("start.reasonLabel")} placeholder={t("start.reasonPlaceholder")} chipsLabel={t("sheet.reasonChips")}
          chips={[t("start.reasons.accountant"), t("start.reasons.accounts")]}
        />
      </SheetForm>
    </EditorSheet>
  );
}
