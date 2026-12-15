import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CheckCircle2, Minus, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { SelectCheckbox, SkeletonRows } from "@/components/admin/admin-bulk";
import { Button, ButtonLink } from "@/components/ui/button";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDate } from "@/shared/format/dates";
import { ExpiredLotCode, type ExpiredLot } from "./ExpiredLotsCard";
import { createOperationKey, parseStockError } from "./stock-format";

type Phase =
  | { kind: "review" }
  | { kind: "confirm" }
  | { kind: "done"; lots: number; units: number; kept: number }
  | { kind: "stale"; lot: ExpiredLot | undefined };

/** Units found on the shelf, per ticked lot. A lot is ticked when it has an entry. */
type Picks = Partial<Record<Id<"stockLots">, number>>;

const lotName = (lot: ExpiredLot) => [lot.productName, lot.label].filter(Boolean).join(" · ");
const defaultPicks = (lots: ExpiredLot[]): Picks =>
  Object.fromEntries(lots.filter((lot) => lot.writable > 0).map((lot) => [lot.lotId, lot.onHand]));

/**
 * Phone review at the shelf: tick the expired lots to write off, lower "Found on the shelf" for units
 * that are missing (they leave as Lost), confirm. The lots are pinned when the sheet opens; each is
 * sent with the revision it showed, so a lot that changed meanwhile refuses the whole write-off.
 */
export function ExpiredLotsReviewSheet({ branchId, branchName, onClose }: {
  branchId: Id<"branches">;
  branchName: string;
  onClose: () => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const live = useQuery(api.commerce.stockLots.expiredLotsReview, { branchId });
  const writeOff = useMutation(api.commerce.stockLots.writeOffExpiredLots);
  const [pinned, setPinned] = useState<ExpiredLot[] | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  const [phase, setPhase] = useState<Phase>({ kind: "review" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [operationKey, setOperationKey] = useState(() => createOperationKey("expired-write-off"));

  if (pinned === null && live) {
    setPinned(live.lots);
    setPicks(defaultPicks(live.lots));
  }
  const lots = pinned ?? [];
  const ticked = lots.filter((lot) => picks[lot.lotId] !== undefined && lot.writable > 0);
  const units = ticked.reduce((sum, lot) => sum + lot.writable, 0);
  const flagged = ticked.filter((lot) => lot.likelyTypedWrong);

  function reload() {
    if (!live) return;
    setPinned(live.lots);
    setPicks(defaultPicks(live.lots));
    setPhase({ kind: "review" });
    setError("");
    setOperationKey(createOperationKey("expired-write-off"));
  }

  function edit(next: Picks) {
    setPicks(next);
    setOperationKey(createOperationKey("expired-write-off"));
  }

  async function submit() {
    setSaving(true);
    setError("");
    try {
      const result = await writeOff({
        branchId, operationKey,
        lots: ticked.map((lot) => ({ lotId: lot.lotId, expectedRevision: lot.revision, found: picks[lot.lotId] ?? lot.onHand })),
      });
      setPhase({ kind: "done", lots: ticked.length, units: result.units, kept: result.skipped.reduce((sum, row) => sum + row.held + row.inBins, 0) });
    } catch (cause) {
      const { payload } = parseStockError(cause, "");
      if (payload?.code === "STALE_STOCK_LOT") {
        setPhase({ kind: "stale", lot: lots.find((lot) => lot.lotId === payload.lotId) });
      } else {
        setError(parseStockError(cause, t("failed")).message);
      }
      setOperationKey(createOperationKey("expired-write-off"));
    } finally {
      setSaving(false);
    }
  }

  const header = (
    <>
      <SheetTitle>{t("sheetTitle")}</SheetTitle>
      <SheetDescription>{t("sheetDescription", { branch: branchName, count: lots.length })}</SheetDescription>
    </>
  );

  let body;
  let footer;
  if (pinned === null) {
    body = <SkeletonRows label={t("sheetTitle")} rows={3} />;
  } else if (phase.kind === "done") {
    const left = live?.lots.length ?? 0;
    body = (
      <div className="grid justify-items-center gap-2 py-6 text-center" role="status">
        <CheckCircle2 aria-hidden className="size-8 text-emerald-600" />
        <p className="font-medium text-foreground">{t("doneTitle", { count: phase.lots, units: phase.units })}</p>
        {phase.kept ? <p className="text-sm text-muted-foreground">{t("skipped", { units: phase.kept })}</p> : null}
        {left === 0 ? (
          <>
            <p className="mt-2 font-medium text-foreground">{t("nothingLeft")}</p>
            <p className="text-sm text-muted-foreground">{t("nothingLeftBody", { branch: branchName })}</p>
          </>
        ) : null}
      </div>
    );
    footer = (
      <>
        {left > 0 ? <Button type="button" variant="outline" onClick={reload}>{t("review", { count: left })}</Button> : null}
        <Button type="button" onClick={onClose}>{t("close")}</Button>
      </>
    );
  } else if (phase.kind === "stale") {
    body = (
      <Callout tone="warning" role="alert" title={phase.lot ? t("staleTitle", { product: lotName(phase.lot), code: phase.lot.code }) : undefined}>
        {t("staleBody")}
      </Callout>
    );
    footer = <Button type="button" onClick={reload} disabled={!live}>{t("reload")}</Button>;
  } else if (lots.length === 0) {
    body = (
      <div className="grid justify-items-center gap-1 py-6 text-center">
        <p className="font-medium text-foreground">{t("emptyTitle")}</p>
        <p className="text-sm text-muted-foreground">{t("emptyBody")}</p>
      </div>
    );
    footer = <Button type="button" onClick={onClose}>{t("close")}</Button>;
  } else if (phase.kind === "confirm") {
    body = (
      <div className="grid gap-3">
        <p className="font-medium text-foreground">{t("confirmTitle", { units })}</p>
        <p className="text-sm text-muted-foreground">{t("confirmLead")}</p>
        <ul className="grid gap-1 text-sm">
          {ticked.map((lot) => (
            <li key={lot.lotId} className="flex items-center justify-between gap-3 border-b border-border/60 py-1.5 last:border-0">
              <span className="min-w-0">{lotName(lot)} · <ExpiredLotCode lot={lot} /></span>
              <span className="font-mono tabular-nums">−{lot.writable}</span>
            </li>
          ))}
        </ul>
        {flagged.map((lot) => (
          <Callout key={lot.lotId} tone="warning">{t("confirmTypedWrong", { code: lot.code })}</Callout>
        ))}
        <p className="text-xs text-muted-foreground">{t("undoHint")}</p>
      </div>
    );
    footer = (
      <>
        <Button type="button" variant="outline" onClick={() => setPhase({ kind: "review" })} disabled={saving}>{t("back")}</Button>
        <Button type="button" onClick={() => void submit()} disabled={saving}>{saving ? t("saving") : t("confirm", { units })}</Button>
      </>
    );
  } else {
    body = (
      <ul className="grid gap-3">
        {lots.map((lot) => (
          <ReviewLot key={lot.lotId} lot={lot} found={picks[lot.lotId]} onChange={(found) => {
            const next = { ...picks };
            if (found === undefined) delete next[lot.lotId];
            else next[lot.lotId] = found;
            edit(next);
          }} />
        ))}
      </ul>
    );
    footer = (
      <Button type="button" className="flex-1 sm:flex-none" disabled={ticked.length === 0} onClick={() => setPhase({ kind: "confirm" })}>
        {ticked.length ? t("writeOff", { count: ticked.length, units }) : t("nothingWritable")}
      </Button>
    );
  }

  return (
    <EditorSheet open onClose={saving ? () => undefined : onClose} header={header}>
      <div data-testid="expired-lots-review" className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{body}</div>
        {footer ? (
          <div className="grid gap-2 border-t border-border px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
            {error ? <p role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>
          </div>
        ) : null}
      </div>
    </EditorSheet>
  );
}

function ReviewLot({ lot, found, onChange }: { lot: ExpiredLot; found: number | undefined; onChange: (found: number | undefined) => void }) {
  const t = useTranslations("Commerce.stock.lots");
  const ticked = found !== undefined;
  const shown = found ?? lot.onHand;
  const missing = lot.onHand - shown;
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3">
      <div className="flex items-start gap-3">
        {lot.writable > 0 ? (
          <SelectCheckbox checked={ticked} onChange={() => onChange(ticked ? undefined : lot.onHand)}
            label={t("select", { product: lotName(lot), code: lot.code })} className="size-11 shrink-0" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{lotName(lot)}</p>
          <p className="text-sm text-muted-foreground">
            <ExpiredLotCode lot={lot} />
            {lot.unidentified ? null : <> · {t("expiredOn", { date: staffDate(lot.expiresAt) })}</>}
            {lot.receivedAt !== undefined && !lot.likelyTypedWrong && !lot.unidentified ? <> · {t("arrivedOn", { date: staffDate(lot.receivedAt) })}</> : null}
          </p>
        </div>
      </div>
      {lot.likelyTypedWrong && lot.receivedAt !== undefined ? (
        <p className="text-sm text-amber-800 dark:text-amber-200">{t("typedWrongHint", { date: staffDate(lot.receivedAt) })}</p>
      ) : null}
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <div><dt className="text-muted-foreground">{t("onHand")}</dt><dd className="font-mono tabular-nums">{lot.onHand}</dd></div>
        <div><dt className="text-muted-foreground">{t("held")}</dt><dd className="font-mono tabular-nums">{lot.held}</dd></div>
        {lot.inBins ? <div><dt className="text-muted-foreground">{t("inBins")}</dt><dd className="font-mono tabular-nums">{lot.inBins}</dd></div> : null}
      </dl>
      {lot.held ? (
        <Callout tone="warning" action={lot.heldOrderId ? (
          <ButtonLink size="sm" variant="outline" href={`/admin/checkout?order=${encodeURIComponent(lot.heldOrderId)}`}>{t("openOrder")}</ButtonLink>
        ) : undefined}>
          {t("heldNote", { count: lot.held })}
        </Callout>
      ) : null}
      {lot.inBins ? <Callout tone="warning">{t("binNote", { count: lot.inBins })}</Callout> : null}
      {ticked ? (
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <span className="mr-auto text-sm font-medium">{t("found")}</span>
            <Button type="button" size="icon" variant="outline" className="size-11" aria-label={t("decrease")}
              disabled={shown <= 0} onClick={() => onChange(shown - 1)}><Minus aria-hidden className="size-4" /></Button>
            <span className="w-10 text-center font-mono text-lg tabular-nums" aria-live="polite">{shown}</span>
            <Button type="button" size="icon" variant="outline" className="size-11" aria-label={t("increase")}
              disabled={shown >= lot.onHand} onClick={() => onChange(shown + 1)}><Plus aria-hidden className="size-4" /></Button>
          </div>
          {missing > 0 ? <p className="text-sm text-muted-foreground">{t("notFound", { count: missing })}</p> : null}
          {shown >= lot.onHand ? <p className="text-xs text-muted-foreground">{t("foundCap")}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
