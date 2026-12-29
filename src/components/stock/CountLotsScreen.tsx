import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight } from "convex/shared/time";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { staffDate } from "@/shared/format/dates";
import { orderLotsForCounting, sheetSystemNumber, type CountLine } from "./count-display";
import { focusNextEntry } from "./count-entry-focus";
import { countError, type CountCopy } from "./count-errors";
import { CountNextBar } from "./CountNextBar";
import { CountEntry } from "./CountSheetParts";
import type { CountAutosave } from "./use-count-autosave";
import { useOpeningGuard } from "./use-opening-guard";
import { lotExpired } from "convex/shared/commerce/stock";

/** A found lot shown at once, until the sheet's lines catch up with the new line. */
function foundLine(lineId: Id<"stockCountLines">, variantId: Id<"productVariants">, label: string, code: string, expiresAt: number): CountLine {
  return {
    _id: lineId, variantId, lotId: undefined, binId: undefined, foundLot: { code, expiresAt }, lotCode: code, lotExpiresAt: expiresAt, unidentified: false,
    label, sku: undefined, barcode: undefined, status: "pending", countedQty: undefined, countedAt: undefined, recountRound: 0, revision: 0,
    addedAfterStart: undefined, newStockPending: undefined, recountAssignee: undefined, canCount: true, countedByYou: false,
  };
}

/**
 * One item, lot by lot, from every line the round has for it (`lines`; undefined while loading).
 * Expired lots come first and carry a red badge. "All lots match" saves each empty lot as matching
 * the system (the server records the balance when the save lands), so it exists only on an open (not
 * blind) count. A lot the round doesn't list is added with its code and expiry while the round is
 * counting; those lock once saved. Each lot takes a count only when `canEdit` says so (a recount, new
 * stock during review).
 */
export function CountLotsScreen({ t, branchId, sessionId, variantId, label, lines, blind, canEdit, canAddLots, autosave, foundFirst = false, scanMarker, onDone, onClose }: {
  t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; variantId: Id<"productVariants">; label: string;
  lines: CountLine[] | undefined; blind: boolean; canEdit: (line: CountLine) => boolean; canAddLots: boolean; autosave: CountAutosave;
  foundFirst?: boolean;
  /** Marks this window as one where a scan still finds an item (`useScanTarget`). */
  scanMarker?: ReactNode;
  onDone: () => void; onClose: () => void;
}) {
  const addFoundLot = useMutation(api.commerce.stockCount.addFoundLot);
  const [found, setFound] = useState<CountLine[]>([]);
  const [adding, setAdding] = useState(foundFirst);
  const [code, setCode] = useState("");
  const [expiry, setExpiry] = useState("");
  const [errors, setErrors] = useState<{ code?: string; expiry?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [now] = useState(() => Date.now());

  const listed = new Set((lines ?? []).map((line) => line._id));
  const all = orderLotsForCounting([...(lines ?? []), ...found.filter((line) => !listed.has(line._id))], now);
  const editable = canAddLots || all.some(canEdit);
  const counted = all.filter((line) => autosave.hasCount(line)).length;
  const empty = all.filter((line) => canEdit(line) && autosave.textOf(line).trim() === "");
  const matchable = blind ? [] : empty.filter((line) => (sheetSystemNumber(line, blind) ?? -1) >= 0);
  // One tap fills every lot's count: the second half of a double tap on the button that opened this must not.
  const justOpened = useOpeningGuard(matchable.length > 0);

  function matchAll() {
    for (const line of matchable) autosave.match(line, sheetSystemNumber(line, blind)!);
  }

  async function saveLot() {
    const trimmed = code.trim();
    const next = {
      ...(trimmed ? {} : { code: t("lots.codeRequired") }),
      ...(expiry ? {} : { expiry: t("lots.expiryRequired") }),
    };
    setErrors(next);
    if (next.code || next.expiry) return;
    setSaving(true);
    setFailure(null);
    try {
      const expiresAt = resortMidnight(expiry);
      const lineId = await addFoundLot({ branchId, sessionId, variantId, code: trimmed, expiresAt });
      if (!listed.has(lineId) && !found.some((line) => line._id === lineId)) setFound([...found, foundLine(lineId, variantId, label, trimmed, expiresAt)]);
      setAdding(false);
      setCode("");
      setExpiry("");
      setSavedNote(true);
    } catch (error) {
      const { code: refusal, text } = countError(t, error);
      if (refusal === "COUNT_LOT_ALREADY_LISTED" || refusal === "INVALID_STOCK_LOT") setErrors({ code: text });
      else if (refusal === "LOT_EXPIRY_CONFLICT" || refusal === "INVALID_LOT_EXPIRY") setErrors({ expiry: text });
      else setFailure(text);
    } finally {
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle className="[overflow-wrap:anywhere]">{label}</SheetTitle>
          <SheetDescription>{t("lots.subtitle", { count: all.length })}{blind ? ` · ${t("blind")}` : ""}</SheetDescription>
        </>
      }
    >
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 py-4 sm:px-6" data-testid="count-lots">
        {scanMarker}
        {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
        {editable && matchable.length ? (
          <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => { if (!justOpened()) matchAll(); }}>
            {empty.length === all.length ? t("lots.allMatch") : t("lots.remainingMatch")}
          </Button>
        ) : null}
        {lines === undefined ? <SkeletonRows label={t("sheet.loading")} rows={2} />
          : all.length === 0 ? <p className="text-sm text-muted-foreground">{t("lots.none")}</p> : null}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {all.map((line) => {
            const expired = line.lotExpiresAt !== undefined && lotExpired(line.lotExpiresAt, now);
            const isFound = Boolean(line.foundLot && !line.lotId);
            const system = sheetSystemNumber(line, blind);
            // Units returned before lot tracking: no lot code and no date (the server sends none).
            const lotLabel = line.unidentified ? t("lots.unidentified") : line.lotCode ?? t("lots.unnamed");
            const date = line.unidentified ? "—" : !expired && line.lotExpiresAt !== undefined ? t("lots.expires", { date: staffDate(line.lotExpiresAt) }) : null;
            return (
              <li key={line._id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-3">
                <div className="grid min-w-0 flex-1 basis-32 gap-1">
                  <span className="flex flex-wrap items-center gap-1.5 font-medium [overflow-wrap:anywhere]">
                    {lotLabel}
                    {isFound ? <StatusBadge tone="accent" label={t("lots.new")} /> : null}
                    {expired && !isFound ? <StatusBadge tone="danger" label={t("lots.expired", { date: staffDate(line.lotExpiresAt!) })} /> : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {date}
                    {system !== undefined ? `${date ? " · " : ""}${t("system", { count: system })}` : null}
                  </span>
                </div>
                {canEdit(line) ? (
                  <CountEntry t={t} line={line} label={`${label} · ${lotLabel}`} autosave={autosave} blind={blind} />
                ) : (
                  <span className="text-sm tabular-nums">{autosave.countedOf(line) ?? t("notCounted")}</span>
                )}
              </li>
            );
          })}
        </ul>
        {savedNote ? <p role="status" className="text-sm text-muted-foreground">{t("lots.saved")}</p> : null}

        {canAddLots ? adding ? (
          <fieldset className="grid gap-3 rounded-lg border border-border p-3" data-testid="found-lot">
            <legend className="px-1 text-sm font-semibold">{t("lots.foundTitle")}</legend>
            <div className="grid gap-1.5">
              <label htmlFor="found-lot-code" className="text-sm font-medium">{t("lots.code")}</label>
              <Input
                id="found-lot-code" value={code} maxLength={80} autoComplete="off" placeholder={t("lots.codePlaceholder")}
                aria-invalid={errors.code ? true : undefined} aria-describedby={errors.code ? "found-lot-code-error" : undefined}
                onChange={(event) => { setCode(event.target.value); setErrors({ ...errors, code: undefined }); }}
                className="min-h-11"
              />
              {errors.code ? <p id="found-lot-code-error" role="alert" className="text-sm text-destructive">{errors.code}</p> : null}
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="found-lot-expiry" className="text-sm font-medium">{t("lots.expiry")}</label>
              <DatePicker
                yearSelect id="found-lot-expiry" value={expiry} placeholder={t("lots.pickDate")}
                onValueChange={(value) => { setExpiry(value); setErrors({ ...errors, expiry: undefined }); }}
                aria-invalid={errors.expiry ? true : undefined} aria-describedby={errors.expiry ? "found-lot-expiry-error" : undefined}
                className="min-h-11"
              />
              {errors.expiry ? <p id="found-lot-expiry-error" role="alert" className="text-sm text-destructive">{errors.expiry}</p> : null}
            </div>
            <p className="text-xs text-muted-foreground">{t("lots.foundHint")}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={() => { setAdding(false); setErrors({}); }}>{t("cancelButton")}</Button>
              <Button type="button" className="min-h-11" disabled={saving} onClick={() => void saveLot()}>
                {saving ? <Spinner label={t("lots.saveLot")} className="text-current" /> : null}
                {t("lots.saveLot")}
              </Button>
            </div>
          </fieldset>
        ) : (
          <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={() => { setAdding(true); setSavedNote(false); }}>
            <Plus aria-hidden className="size-4" />
            {t("lots.found")}
          </Button>
        ) : null}
        <CountNextBar t={t} onNext={(from) => { void autosave.flush(); focusNextEntry(from); }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <span className="text-sm text-muted-foreground" role="status">{t("lots.progress", { count: counted, total: all.length })}</span>
        <Button type="button" className="min-h-11" onClick={onDone}>{editable ? t("lots.done") : t("close")}</Button>
      </div>
    </EditorSheet>
  );
}
