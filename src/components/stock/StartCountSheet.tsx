import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COUNT_ITEM_LIMIT, COUNT_MAX_COUNTERS } from "convex/shared/commerce/stockCount";
import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { countingValues } from "@/components/checkout/commerce-refusals";
import { Button, ButtonLink } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useRouter } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { CountRowExample, CountWhileSelling } from "./CountExamples";
import { countError, type CountCopy } from "./count-errors";
import { createOperationKey } from "./stock-format";
import { StockVariantPickerDialog, type BalancePickerRow } from "./StockVariantPicker";
import { useOpeningGuard } from "./use-opening-guard";

type ScopeKind = "branch" | "items" | "bin" | "category";
const KINDS: readonly ScopeKind[] = ["branch", "items", "bin", "category"];
type SalesMode = "keep" | "pause";
const SALES_MODES: readonly SalesMode[] = ["keep", "pause"];
/** Picked items shown as chips; the rest are summed up. */
const CHIPS_SHOWN = 6;
/** "Straw beach hat · Natural", or the product name alone when the item has no option of its own, as the till names it. */
const itemName = (row: BalancePickerRow) => (row.label && row.label !== row.productName ? `${row.productName} · ${row.label}` : row.productName);

/**
 * Start a count: one sheet, one-line choices. The scope (whole branch, picked items, one bin or one
 * category), blind (on by default), optional named counters. Starting writes nothing to stock; the
 * round prepares its lines in the background and opens for counting. During the count the branch keeps
 * selling, or the till refuses the counted items until the round is posted or cancelled. The choice is
 * fixed for the round; pausing a whole branch asks once more.
 */
export function StartCountSheet({ branchId, branchName, canStart, recountUnits, onClose }: {
  branchId: Id<"branches">; branchName: string; canStart: boolean; recountUnits: number; onClose: () => void;
}) {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const commerce = useTranslations("Commerce") as unknown as CountCopy;
  const confirm = useConfirm();
  const router = useRouter();
  const startCount = useMutation(api.commerce.stockCount.startCount);
  const [kind, setKind] = useState<ScopeKind>("branch");
  const [picks, setPicks] = useState<BalancePickerRow[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [binId, setBinId] = useState<Id<"stockBins"> | null>(null);
  const [categoryId, setCategoryId] = useState<Id<"productCategories"> | null>(null);
  const [blind, setBlind] = useState(true);
  const [salesMode, setSalesMode] = useState<SalesMode>("keep");
  const [counters, setCounters] = useState<Id<"staffGrants">[]>([]);
  const [allPicks, setAllPicks] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // It opens ready to start a whole-branch count: the second half of a double tap must not start one.
  const justOpened = useOpeningGuard(canStart);
  // One key per set of choices, kept until a start succeeds: a double tap or a retry after a lost answer
  // starts one round. A refused start wrote nothing, so the same key is safe to send again.
  const attempt = useRef<{ payload: string; key: string } | null>(null);

  const scope = kind === "items" ? { kind, variantIds: picks.map((row) => row.variantId) }
    : kind === "bin" ? (binId ? { kind, binId } : null)
      : kind === "category" ? (categoryId ? { kind, categoryId } : null)
        : { kind };
  const options = useQuery(api.commerce.stockCount.countStartOptions, canStart ? { branchId } : "skip");
  const categories = useQueryStatus(api.commerce.stock.listCategories, canStart && kind === "category" ? { branchId } : "skip");
  const preview = useQueryStatus(api.commerce.stockCount.previewCountStart, canStart && scope ? { branchId, scope } : "skip").data;
  const openCount = preview?.openCount ?? null;
  const emptyBin = kind === "bin" && preview?.emptyBin === true;
  const atLimit = kind === "items" && picks.length >= COUNT_ITEM_LIMIT;
  const estimate = kind === "items" ? picks.length : preview && !preview.estimateCapped ? preview.estimate : null;

  function choose(next: ScopeKind) {
    setKind(next);
    setFieldError(null);
    setFailure(null);
  }

  function addPicks(rows: BalancePickerRow[]) {
    const seen = new Set(picks.map((row) => row.variantId));
    const merged = [...picks, ...rows.filter((row) => !seen.has(row.variantId))];
    setPicks(merged.slice(0, COUNT_ITEM_LIMIT));
    setFieldError(merged.length > COUNT_ITEM_LIMIT ? t("errors.itemsLimit") : null);
  }

  function missing() {
    if (kind === "items" && picks.length === 0) return t("errors.itemsRequired");
    if (kind === "bin" && !binId) return t("errors.binRequired");
    if (kind === "category" && !categoryId) return t("errors.categoryRequired");
    return null;
  }

  async function start() {
    if (starting) return;
    const problem = missing();
    if (problem || !scope || emptyBin) {
      setFieldError(problem);
      return;
    }
    if (salesMode === "pause" && kind === "branch") {
      setStarting(true);
      const ok = await confirm({
        title: t("start.pauseConfirmTitle", { branch: branchName }),
        description: t("start.pauseConfirm", { branch: branchName }),
        confirmLabel: t("start.pauseConfirmButton"),
        cancelLabel: t("cancelButton"),
        destructive: true,
      });
      setStarting(false);
      if (!ok) return;
    }
    const payload = JSON.stringify({ scope, blind, counters, salesMode });
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: createOperationKey("count-start") };
    setStarting(true);
    setFailure(null);
    try {
      const sessionId = await startCount({
        branchId, operationKey: attempt.current.key, scope, blind, salesMode, ...(counters.length ? { counters } : {}),
      });
      onClose();
      router.push(`/admin/stock/counts/${sessionId}`);
    } catch (error) {
      const { code, text } = countError(t, error, "errors.couldNotStart");
      // The open round shows from the preview; a field problem sits under its field.
      if (code === "COUNT_ALREADY_OPEN") setFailure(null);
      else if (code === "COUNT_ITEMS_LIMIT" || code === "COUNT_ITEMS_REQUIRED" || code === "COUNT_BIN_EMPTY") setFieldError(text);
      else setFailure(text);
    } finally {
      setStarting(false);
    }
  }

  const header = (
    <>
      <SheetTitle>{t("start.title")}</SheetTitle>
      <SheetDescription>{t("start.description", { branch: branchName })}</SheetDescription>
    </>
  );
  if (!canStart || openCount) {
    return (
      <EditorSheet open onClose={onClose} header={header}>
        <div className="grid content-start gap-4 px-5 py-4 sm:px-6" data-testid="start-count">
          {!canStart ? (
            <Callout tone="warning" role="status" title={t("start.leadsOnly")}>{t("start.leadsOnlyHint")}</Callout>
          ) : (
            <Callout tone="warning" role="status">{t("errors.alreadyOpen", { branch: branchName })}</Callout>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          <Button type="button" variant="ghost" className="min-h-11" onClick={onClose}>{t("close")}</Button>
          {openCount ? (
            <ButtonLink href={`/admin/stock/counts/${openCount.sessionId}`} className="min-h-11" onClick={onClose}>{t("start.continue")}</ButtonLink>
          ) : null}
        </div>
      </EditorSheet>
    );
  }

  const binName = options?.bins.find((bin) => bin.binId === binId)?.name ?? "";
  const categoryName = categories.data?.find((category) => category._id === categoryId)?.name ?? "";
  // The till names the bin or category, else the branch, as the server's refusal does.
  const scopeName = kind === "bin" && binName ? binName : kind === "category" && categoryName ? categoryName : branchName;
  const [firstPick] = picks;
  const pauseNote = kind === "branch" ? t("start.pauseAll", { scope: scopeName })
    : estimate !== null && estimate > 0 ? t("start.pauseItems", { count: estimate, scope: scopeName })
      : t("start.pauseSome", { scope: scopeName });
  const cashierLine = commerce("refusals.stockBeingCounted", countingValues(
    firstPick ? itemName(firstPick) : t("start.cashierItem"),
    scopeName,
    options?.leads ?? [],
  ));
  return (
    <EditorSheet open onClose={() => { if (!starting) onClose(); }} header={header}>
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-5 py-4 sm:px-6" data-testid="start-count">
        {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}

        <section className="grid gap-2" aria-labelledby="count-scope">
          <h3 id="count-scope" className="text-sm font-semibold">{t("start.what")}</h3>
          <ToggleGroup<ScopeKind> aria-labelledby="count-scope" value={kind} onValueChange={choose} className="grid w-full grid-cols-2 sm:grid-cols-4">
            {KINDS.map((value) => (
              <ToggleGroupItem key={value} value={value} disabled={starting} className="min-h-11 text-sm">{t(`scope.${value}`)}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p className="text-sm text-muted-foreground">{t(`start.hint.${kind}`)}</p>

          {kind === "items" ? (
            <div className="grid gap-2">
              <Button type="button" variant="secondary" className="min-h-11 justify-self-start" disabled={starting || atLimit} onClick={() => setPickerOpen(true)}>
                <Plus aria-hidden className="size-4" />
                {t("start.findItems")}
              </Button>
              <p className="text-sm text-muted-foreground" data-testid="picked-count">{t("start.picked", { count: picks.length, max: COUNT_ITEM_LIMIT })}</p>
              {picks.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t("start.pickedLabel")}>
                  {(allPicks ? picks : picks.slice(0, CHIPS_SHOWN)).map((row) => (
                    <li key={row.variantId} className="flex min-h-11 max-w-full items-center gap-1 rounded-full border border-border bg-muted/40 ps-3 text-sm">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{itemName(row)}</span>
                      <Button
                        type="button" variant="ghost" size="icon" className="size-11 rounded-full"
                        aria-label={t("start.unpick", { name: row.productName })}
                        onClick={() => { setPicks(picks.filter((pick) => pick.variantId !== row.variantId)); setFieldError(null); }}
                      >
                        <X aria-hidden className="size-4" />
                      </Button>
                    </li>
                  ))}
                  {!allPicks && picks.length > CHIPS_SHOWN ? (
                    <li>
                      <Button type="button" variant="ghost" className="min-h-11 rounded-full px-3" onClick={() => setAllPicks(true)}>
                        {t("start.more", { count: picks.length - CHIPS_SHOWN })}
                      </Button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {atLimit && !fieldError ? <p className="text-sm text-muted-foreground" role="status">{t("errors.itemsLimit")}</p> : null}
            </div>
          ) : null}

          {kind === "bin" ? (
            <div className="grid gap-1.5">
              <label htmlFor="count-bin" className="text-sm font-medium">{t("scope.bin")}</label>
              <SelectField
                id="count-bin"
                value={binId ?? ""}
                onValueChange={(value) => { setBinId(value as Id<"stockBins">); setFieldError(null); }}
                options={(options?.bins ?? []).map((bin) => ({ value: bin.binId, label: bin.name }))}
                disabled={starting}
                aria-invalid={Boolean(fieldError || emptyBin) || undefined}
                aria-describedby={fieldError || emptyBin ? "count-scope-error" : undefined}
                className="min-h-11"
              />
              {options && !options.bins.length ? <p className="text-sm text-muted-foreground">{t("start.noBins")}</p> : null}
            </div>
          ) : null}

          {kind === "category" ? (
            <div className="grid gap-1.5">
              <label htmlFor="count-category" className="text-sm font-medium">{t("scope.category")}</label>
              <SelectField
                id="count-category"
                value={categoryId ?? ""}
                onValueChange={(value) => { setCategoryId(value as Id<"productCategories">); setFieldError(null); }}
                options={(categories.data ?? []).map((category) => ({ value: category._id, label: category.name }))}
                disabled={starting}
                aria-invalid={Boolean(fieldError) || undefined}
                aria-describedby={fieldError ? "count-scope-error" : undefined}
                className="min-h-11"
              />
            </div>
          ) : null}

          {fieldError || emptyBin ? (
            <p id="count-scope-error" role="alert" className="text-sm text-destructive">{fieldError ?? t("errors.binEmpty", { name: binName })}</p>
          ) : null}
        </section>

        <section className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
          <div className="grid min-w-0 gap-0.5">
            <label htmlFor="count-blind" className="text-sm font-semibold">
              {t("start.blind")} <span className="ms-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{t("start.recommended")}</span>
            </label>
            <p className="text-sm text-muted-foreground">{t("start.blindLead")}</p>
          </div>
          <Switch id="count-blind" checked={blind} disabled={starting} onCheckedChange={setBlind} />
          <div className="col-span-2 grid gap-1">
            <p className="text-xs font-medium text-muted-foreground">{t("start.counterSees")}</p>
            <CountRowExample
              name={firstPick ? itemName(firstPick) : t("start.example")} sku={firstPick?.sku} onHand={firstPick ? firstPick.onHand : 12} blind={blind}
              label={t(blind ? "start.blindHint" : "start.openHint")}
            />
          </div>
        </section>

        <section className="grid gap-2" aria-labelledby="count-counters">
          <h3 id="count-counters" className="text-sm font-semibold">{t("start.counters")}</h3>
          {options?.counters.length ? (
            <div className="flex flex-wrap gap-1.5">
              {options.counters.map((row) => {
                const on = counters.includes(row.staffGrantId);
                return (
                  <button
                    key={row.staffGrantId}
                    type="button"
                    aria-pressed={on}
                    disabled={starting || (!on && counters.length >= COUNT_MAX_COUNTERS)}
                    onClick={() => setCounters(on ? counters.filter((id) => id !== row.staffGrantId) : [...counters, row.staffGrantId])}
                    className={cn(
                      "min-h-11 max-w-full rounded-full border px-3 text-sm [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-muted disabled:opacity-50",
                    )}
                  >
                    {row.label}
                  </button>
                );
              })}
            </div>
          ) : null}
          {counters.length >= COUNT_MAX_COUNTERS ? <p className="text-sm text-muted-foreground" role="status">{t("errors.countersLimit", { max: COUNT_MAX_COUNTERS })}</p> : null}
          <p className="text-sm text-muted-foreground">{t("start.countersHint")}</p>
        </section>

        <section className="grid gap-2" aria-labelledby="count-sales">
          <h3 id="count-sales" className="text-sm font-semibold">{t("start.during")}</h3>
          <ToggleGroup<SalesMode> aria-labelledby="count-sales" value={salesMode} onValueChange={setSalesMode} className="grid w-full grid-cols-2">
            {SALES_MODES.map((value) => (
              <ToggleGroupItem key={value} value={value} disabled={starting} className="min-h-11 text-sm">
                {t(value === "keep" ? "start.keepSelling" : "start.pause")}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {salesMode === "keep" ? <CountWhileSelling label={t("start.keepSellingHint")} /> : <p className="text-sm text-muted-foreground">{t("start.pauseHint")}</p>}
          {salesMode === "pause" ? (
            <>
              <Callout tone="warning" role="status">{pauseNote}</Callout>
              <div className="grid gap-0.5 rounded-lg bg-muted/60 px-3 py-2" data-testid="cashier-sees">
                <p className="text-xs font-medium text-muted-foreground">{t("start.cashierSees")}</p>
                <p className="text-sm">{cashierLine}</p>
              </div>
            </>
          ) : null}
        </section>

        <section className="grid gap-0.5">
          <h3 className="text-sm font-semibold">{t("start.rule", { count: recountUnits })}</h3>
          <p className="text-sm text-muted-foreground">{t("start.ruleHint")}</p>
        </section>
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <Button type="button" variant="ghost" className="min-h-11" disabled={starting} onClick={onClose}>{t("cancelButton")}</Button>
        <Button type="button" className="min-h-11" disabled={starting || emptyBin} onClick={() => { if (!justOpened()) void start(); }}>
          {starting ? <Spinner label={t("start.submit")} className="text-current" /> : null}
          {salesMode === "pause" ? t("start.submitPause")
            : estimate !== null && estimate > 0 ? t("start.submitWith", { count: estimate }) : t("start.submit")}
        </Button>
      </div>
      <StockVariantPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        branchId={branchId}
        selectedIds={picks.map((row) => row.variantId)}
        maxLines={COUNT_ITEM_LIMIT}
        title={t("start.pickTitle")}
        description={t("start.pickDescription")}
        onSelectMany={addPicks}
      />
    </EditorSheet>
  );
}
