import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CheckCircle2, Minus, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { SelectCheckbox, SkeletonRows } from "@/components/admin/admin-bulk";
import { orderPath } from "@/components/checkout/checkout-source";
import { Button, ButtonLink } from "@/components/ui/button";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDate } from "@/shared/format/dates";
import { ExpiredLotCode, itemName, lotCodeText, LotsBoundary } from "./ExpiredLotsCard";
import { SplitBar, SplitKey } from "./SplitBar";
import { createOperationKey, parseStockError, stockLotHref } from "./stock-format";
import { FixExpirySheet } from "./StockLotCorrection";
import { useOpeningGuard } from "./use-opening-guard";

export type ExpiredLot = FunctionReturnType<typeof api.commerce.stockLots.expiredLotsToWriteOff>["lots"][number];

/** A written-off lot with units that stay in stock, held for an order or in a bin. */
type KeptLot = { lot: ExpiredLot; held: number; inBins: number };

type Phase =
  | { kind: "review" }
  | { kind: "confirm" }
  | { kind: "done"; lots: number; units: number; kept: KeptLot[] }
  | { kind: "stale"; lot: ExpiredLot | undefined };

/** Free units found on the shelf, per ticked lot. A lot is ticked when it has an entry. */
type Picks = Partial<Record<Id<"stockLots">, number>>;

/** Refusals that mean a lot changed after the review (also its date fixed elsewhere): reload instead of retrying. */
const STALE_CODES = new Set(["STALE_STOCK_LOT", "STOCK_FOUND_NOT_FREE", "STOCK_LOT_NOT_EXPIRED"]);

const defaultPicks = (lots: ExpiredLot[]): Picks =>
  Object.fromEntries(lots.filter((lot) => lot.writable > 0).map((lot) => [lot.lotId, lot.writable]));
/** The review's order: lots that look typed wrong first, then the oldest. */
const reviewOrder = (a: ExpiredLot, b: ExpiredLot) => Number(b.likelyTypedWrong) - Number(a.likelyTypedWrong) || a.expiresAt - b.expiresAt;

/**
 * Phone review at the shelf: tick the expired lots to write off, lower "Found on the shelf" for free units
 * that are missing (they leave as Lost), confirm. The lots are pinned when the sheet opens; each is sent
 * with the revision and free units it showed, so a lot that changed meanwhile refuses the whole write-off.
 */
export function ExpiredLotsReviewSheet({ branchId, branchName, onClose, onPosted }: {
  branchId: Id<"branches">;
  branchName: string;
  onClose: () => void;
  /** Stock was written off, so a page's Undo for something posted before it is out of date. */
  onPosted?: () => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const [busy, setBusy] = useState(false);
  const header = (
    <>
      <SheetTitle>{t("sheetTitle")}</SheetTitle>
      <SheetDescription>{t("sheetDescription", { branch: branchName })}</SheetDescription>
    </>
  );
  return (
    <EditorSheet open onClose={busy ? () => undefined : onClose} header={header}>
      <div data-testid="expired-lots-review" className="flex min-h-0 flex-1 flex-col">
        <LotsBoundary resetKey={branchId}>
          <LeadOnly branchId={branchId} onClose={onClose}>
            <LotsBoundary resetKey={branchId}>
              <ReviewBody branchId={branchId} branchName={branchName} onClose={onClose} onBusy={setBusy} onPosted={onPosted} />
            </LotsBoundary>
          </LeadOnly>
        </LotsBoundary>
      </div>
    </EditorSheet>
  );
}

/** A link can open the sheet for someone who can't write lots off: it says who can. */
function LeadOnly({ branchId, onClose, children }: { branchId: Id<"branches">; onClose: () => void; children: ReactNode }) {
  const t = useTranslations("Commerce.stock.lots");
  const review = useQuery(api.commerce.stockLots.expiredLotsReview, { branchId });
  if (!review || review.canWriteOff) return children;
  return (
    <div className="grid justify-items-start gap-3 px-5 py-4 text-sm sm:px-6">
      <p>{review.lots.length ? t("cardReceiver") : t("emptyTitle")}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>{t("close")}</Button>
    </div>
  );
}

function ReviewBody({ branchId, branchName, onClose, onBusy, onPosted }: {
  branchId: Id<"branches">;
  branchName: string;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
  onPosted?: () => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const live = useQuery(api.commerce.stockLots.expiredLotsToWriteOff, { branchId });
  const writeOff = useMutation(api.commerce.stockLots.writeOffExpiredLots);
  const [pinned, setPinned] = useState<ExpiredLot[] | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  const [phase, setPhase] = useState<Phase>({ kind: "review" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [operationKey, setOperationKey] = useState(() => createOperationKey("expired-write-off"));
  const [fixing, setFixing] = useState<ExpiredLot | null>(null);
  /** The last date fix: the lot leaves the list, and comes back with its new date if that has passed too. */
  const [fixed, setFixed] = useState<{ lot: ExpiredLot; sellsAgain: boolean; refreshed: boolean } | null>(null);

  if (pinned === null && live) {
    setPinned(live.lots);
    setPicks(defaultPicks(live.lots));
  }
  if (fixed && !fixed.refreshed && !fixed.sellsAgain && live && pinned) {
    const fresh = live.lots.find((lot) => lot.lotId === fixed.lot.lotId && lot.expiresAt !== fixed.lot.expiresAt);
    if (fresh) {
      setFixed({ ...fixed, refreshed: true });
      setPinned([...pinned.filter((lot) => lot.lotId !== fresh.lotId), fresh].sort(reviewOrder));
    }
  }
  const lots = pinned ?? [];
  const ticked = lots.filter((lot) => picks[lot.lotId] !== undefined && lot.writable > 0);
  const units = ticked.reduce((sum, lot) => sum + lot.writable, 0);
  const flagged = ticked.filter((lot) => lot.likelyTypedWrong);
  // The lots come ticked: the second half of a double tap on the button that opened this doesn't move on to confirm.
  const justOpened = useOpeningGuard(ticked.length > 0);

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

  function dateFixed(lot: ExpiredLot, sellsAgain: boolean) {
    setFixing(null);
    setFixed({ lot, sellsAgain, refreshed: false });
    setPinned((current) => current && current.filter((row) => row.lotId !== lot.lotId));
    const next = { ...picks };
    delete next[lot.lotId];
    edit(next);
  }

  async function submit() {
    setSaving(true);
    onBusy(true);
    setError("");
    try {
      const result = await writeOff({
        branchId, operationKey,
        lots: ticked.map((lot) => ({ lotId: lot.lotId, expectedRevision: lot.revision, free: lot.writable, found: picks[lot.lotId] ?? lot.writable })),
      });
      const kept = result.skipped.flatMap(({ lotId, held, inBins }) => {
        const lot = lots.find((row) => row.lotId === lotId);
        return lot ? [{ lot, held, inBins }] : [];
      });
      setPhase({ kind: "done", lots: ticked.length, units: result.units, kept });
      onPosted?.();
    } catch (cause) {
      const { payload, message } = parseStockError(cause, t("failed"));
      if (payload?.code && STALE_CODES.has(payload.code)) {
        setPhase({ kind: "stale", lot: lots.find((lot) => lot.lotId === payload.lotId) });
      } else {
        setError(message);
      }
      setOperationKey(createOperationKey("expired-write-off"));
    } finally {
      setSaving(false);
      onBusy(false);
    }
  }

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
        {phase.kept.length ? (
          <>
            <p className="text-sm text-muted-foreground">{t("skipped", { units: phase.kept.reduce((sum, row) => sum + row.held + row.inBins, 0) })}</p>
            <ul className="grid gap-1 text-sm">
              {phase.kept.map((row) => (
                <li key={row.lot.lotId}>{itemName(row.lot)} · <ExpiredLotCode lot={row.lot} /> · <KeptUnits held={row.held} inBins={row.inBins} /></li>
              ))}
            </ul>
          </>
        ) : null}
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
    const lot = phase.lot;
    body = (
      <Callout tone="warning" role="alert" title={lot ? t("staleTitle", { product: itemName(lot), code: lotCodeText(t, lot) }) : undefined}>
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
        <p className="font-medium text-foreground">{t("confirmTitle", { units, count: ticked.length })}</p>
        <p className="text-sm text-muted-foreground">{t("confirmLead")}</p>
        <ul className="grid gap-1 text-sm">
          {ticked.map((lot) => (
            <li key={lot.lotId} className="flex items-center justify-between gap-3 border-b border-border/60 py-1.5 last:border-0">
              <span className="min-w-0">
                {itemName(lot)} · <ExpiredLotCode lot={lot} />
                {lot.held || lot.inBins ? (
                  <span className="block text-xs text-muted-foreground">{t("stays")}: <KeptUnits held={lot.held} inBins={lot.inBins} /></span>
                ) : null}
              </span>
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
        {/* A second tap meant for the button before must not answer the question: on a phone Back takes its place. */}
        <Button type="button" variant="outline" className="order-1 w-full sm:order-none sm:w-auto" onClick={() => setPhase({ kind: "review" })} disabled={saving}>{t("back")}</Button>
        <Button type="button" className="w-full sm:w-auto" onClick={(event) => { if (event.detail < 2) void submit(); }} disabled={saving}>
          {saving ? t("saving") : t("confirm", { units, count: ticked.length })}
        </Button>
      </>
    );
  } else {
    body = (
      <ul className="divide-y divide-border">
        {lots.map((lot) => (
          <ReviewLot key={lot.lotId} lot={lot} found={picks[lot.lotId]} onFixDate={lot.unidentified ? undefined : () => setFixing(lot)} onChange={(found) => {
            const next = { ...picks };
            if (found === undefined) delete next[lot.lotId];
            else next[lot.lotId] = found;
            edit(next);
          }} />
        ))}
      </ul>
    );
    footer = (
      <Button type="button" className="flex-1 sm:flex-none" disabled={ticked.length === 0} onClick={() => { if (!justOpened()) setPhase({ kind: "confirm" }); }}>
        {ticked.length ? t("writeOff", { count: ticked.length, units }) : lots.some((lot) => lot.writable > 0) ? t("tickLots") : t("nothingWritable")}
      </Button>
    );
  }

  const fixedNotice = fixed && phase.kind === "review" ? (
    <Callout tone="success" role="status" className="mb-3">
      {t(fixed.sellsAgain ? "fix.doneSells" : "fix.doneStill", { code: fixed.lot.code })}
    </Callout>
  ) : null;

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{fixedNotice}{body}</div>
      {fixing ? (
        <FixExpirySheet branchId={branchId} lot={fixing} likelyTypedWrong={fixing.likelyTypedWrong}
          onClose={() => setFixing(null)} onSaved={({ sellsAgain }) => dateFixed(fixing, sellsAgain)} />
      ) : null}
      {footer ? (
        <div className="grid gap-2 border-t border-border px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
          {error ? <p role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
          <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>
        </div>
      ) : null}
    </>
  );
}

/** "Held 1 · In bins 2": the units of a lot a write-off leaves in stock. */
function KeptUnits({ held, inBins }: { held: number; inBins: number }) {
  const t = useTranslations("Commerce.stock.lots");
  return <>{[held ? `${t("held")} ${held}` : null, inBins ? `${t("inBins")} ${inBins}` : null].filter(Boolean).join(" · ")}</>;
}

/**
 * Where a lot's units are, drawn to scale: free ones, which the tick writes off, and those that stay until something
 * else is done, each with the way there. A lot that is all free needs no bar.
 */
function LotParts({ lot }: { lot: ExpiredLot }) {
  const t = useTranslations("Commerce.stock.lots");
  const link = "ml-auto max-sm:min-h-11 pointer-coarse:min-h-11";
  return (
    <div className="grid gap-1 text-sm">
      <SplitBar className="h-2.5" parts={[{ units: lot.writable, tone: "done" }, { units: lot.held, tone: "held" }, { units: lot.inBins, tone: "rest" }]} />
      <ul className="grid">
        <li className="flex min-h-8 items-center gap-2"><SplitKey tone="done" />{t("free", { count: lot.writable })}</li>
        {lot.held ? (
          <li className="flex flex-wrap items-center gap-x-2">
            <SplitKey tone="held" /><span className="font-medium">{t("held")} {lot.held}</span>
            {lot.heldOrderId ? <ButtonLink size="sm" variant="ghost" className={link} href={orderPath(lot.heldOrderId)}>{t("openOrder")}</ButtonLink> : null}
            <span className="basis-full pl-4.5 text-xs text-muted-foreground">{t("heldNote", { count: lot.held })}</span>
          </li>
        ) : null}
        {lot.inBins ? (
          <li className="flex flex-wrap items-center gap-x-2">
            <SplitKey tone="rest" /><span className="font-medium">{t("inBins")} {lot.inBins}</span>
            <ButtonLink size="sm" variant="ghost" className={link} href={stockLotHref(lot.variantId, "/admin/stock/balances", lot.lotId)}>{t("moveBins")}</ButtonLink>
            <span className="basis-full pl-4.5 text-xs text-muted-foreground">{t("binNote", { count: lot.inBins })}</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function ReviewLot({ lot, found, onChange, onFixDate }: {
  lot: ExpiredLot;
  found: number | undefined;
  onChange: (found: number | undefined) => void;
  /** Absent for the placeholder lot, whose date can't be fixed. */
  onFixDate?: () => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const code = lotCodeText(t, lot);
  const ticked = found !== undefined;
  const shown = found ?? lot.writable;
  const missing = lot.writable - shown;
  const days = lot.daysAfterArrival ?? 0;
  return (
    <li className="grid gap-2 py-3 first:pt-0">
      <div className="flex items-start gap-3">
        {lot.writable > 0 ? (
          <SelectCheckbox checked={ticked} onChange={() => onChange(ticked ? undefined : lot.writable)}
            label={t("select", { product: itemName(lot), code })} className="size-11 shrink-0" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{itemName(lot)}</p>
          <p className="text-sm text-muted-foreground">
            <ExpiredLotCode lot={lot} />
            {lot.unidentified ? null : <> · {t("expiredOn", { date: staffDate(lot.expiresAt) })}</>}
            {lot.receivedAt !== undefined && !lot.likelyTypedWrong && !lot.unidentified ? <> · {t("arrivedOn", { date: staffDate(lot.receivedAt) })}</> : null}
          </p>
        </div>
      </div>
      {lot.likelyTypedWrong && lot.receivedAt !== undefined ? (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          {t("typedWrongHint", { date: staffDate(lot.receivedAt), days: Math.abs(days), direction: days < 0 ? "before" : "after" })}
        </p>
      ) : null}
      {lot.unchecked ? <Callout tone="warning">{t("unchecked")}</Callout> : lot.held || lot.inBins ? <LotParts lot={lot} /> : null}
      {/* Fix date is a second answer beside the write-off, one tap away. */}
      <div className="flex items-center justify-between gap-3">
        {lot.unchecked || lot.held || lot.inBins ? <span /> : <p className="text-sm tabular-nums">{t("onHand")} <strong className="font-semibold">{lot.onHand}</strong></p>}
        {onFixDate ? (
          <Button type="button" size="sm" variant="ghost" className="-my-1 min-h-11 sm:min-h-9" aria-label={t("fixDateFor", { code })} onClick={onFixDate}>
            {t("fixDate")}
          </Button>
        ) : null}
      </div>
      {ticked ? (
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <span className="mr-auto text-sm font-medium">{t("found")}</span>
            <Button type="button" size="icon" variant="outline" className="size-11" aria-label={t("decrease", { code })}
              disabled={shown <= 0} onClick={() => onChange(shown - 1)}><Minus aria-hidden className="size-4" /></Button>
            <output className="w-10 text-center font-mono text-lg tabular-nums" aria-live="polite" aria-label={t("foundCount", { code, count: shown })}>{shown}</output>
            <Button type="button" size="icon" variant="outline" className="size-11" aria-label={t("increase", { code })}
              disabled={shown >= lot.writable} onClick={() => onChange(shown + 1)}><Plus aria-hidden className="size-4" /></Button>
          </div>
          {lot.held || lot.inBins ? <p className="text-xs text-muted-foreground">{t("foundFree", { count: lot.writable })}</p> : null}
          {missing > 0 ? <p className="text-sm text-muted-foreground">{t("notFound", { count: missing })}</p> : null}
          {shown >= lot.writable && !lot.held && !lot.inBins ? <p className="text-xs text-muted-foreground">{t("foundCap")}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
