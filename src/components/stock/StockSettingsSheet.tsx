import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { loosensSellMode, STOCK_MODE_REASON_MAX, type StockSellMode } from "convex/shared/commerce/stock";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { HistoryDisclosure, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { commerceRefusal, refusalText } from "@/components/checkout/commerce-refusals";
import type { CommerceCopy } from "@/components/checkout/types";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { parseCount } from "./count-display";
import { parseStockError } from "./stock-format";

const MODES: readonly StockSellMode[] = ["off", "warn", "block"];

/** What the chip and sheet read from commerce.stock.access. */
export type StockModeAccess = {
  sellMode: StockSellMode; blockUnlocked: boolean; canChangeMode: boolean; policyRevision: number;
  /** Stocktake recount rule: a counted line this many units off needs a recount or a reason. */
  countRecountUnits: number;
  /** Whether the branch gets the 08:00 morning stock digest. */
  morningDigest: boolean;
};

/** Today's message as the staff LINE would get it now, in the words the server sends. Its links don't open. */
function DigestToday({ branchId }: { branchId: Id<"branches"> }) {
  const t = useTranslations("Commerce.stock.digest");
  const line = useQuery(api.commerce.stockDigest.preview, { branchId });
  if (line === undefined) return <Spinner label={t("today")} />;
  if (line === null) return <p role="status" className="text-sm text-muted-foreground">{t("todayNone")}</p>;
  return (
    <div className="rounded-xl bg-muted p-3">
      <p data-testid="digest-today" className="w-fit max-w-full rounded-2xl rounded-tl-sm bg-card p-3 text-sm whitespace-pre-line shadow-xs wrap-anywhere">{line}</p>
    </div>
  );
}

/**
 * The owner's Stock settings for one branch: the checkout stock mode, the stocktake recount rule
 * (whole units; rounds copy it when they start) and the morning stock digest. Block stays disabled until a
 * whole-branch count unlocks it; loosening (Block → Warn, anything → Off) needs a reason. The save
 * sends the revision the sheet read, so a change made elsewhere meanwhile is refused, not lost; when
 * the live mode moves under the open sheet, the owner's choice is dropped and they choose again.
 */
export function StockSettingsSheet({
  branchId,
  branchName,
  access,
  offline,
  onClose,
  onSaved,
}: {
  branchId: Id<"branches">;
  branchName: string;
  access: StockModeAccess;
  /** Lost connection: Save is off (a save would only queue), and Cancel and close always work. */
  offline: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const commerce = useTranslations("Commerce");
  const t = useTranslations("Commerce.stock.mode");
  const countT = useTranslations("Commerce.stock.count");
  const digestT = useTranslations("Commerce.stock.digest");
  const setStockMode = useMutation(api.commerce.stock.setStockMode);
  const setCountRule = useMutation(api.commerce.stockCount.setCountRule);
  const setMorningDigest = useMutation(api.commerce.stockDigest.setMorningDigest);
  // Who the digest email reaches: the branch's stock leads and buyers with an address.
  const audience = useQuery(api.commerce.stockDigest.audience, { branchId });
  // What the owner is changing from, and the revision the save sends.
  const [read, setRead] = useState({ mode: access.sellMode, revision: access.policyRevision, units: access.countRecountUnits, digest: access.morningDigest });
  const [choice, setChoice] = useState<StockSellMode>(access.sellMode);
  const [digest, setDigest] = useState(access.morningDigest);
  const [unitsText, setUnitsText] = useState(String(access.countRecountUnits));
  const units = parseCount(unitsText);
  const unitsValid = units.kind === "value" && units.value >= 1;
  const ruleChanged = unitsValid && units.value !== read.units;
  const modeChanged = choice !== read.mode;
  const digestChanged = digest !== read.digest;
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<{ message: string; stale: boolean } | null>(null);
  // The mode another owner switched to while this sheet was open.
  const [changedTo, setChangedTo] = useState<StockSellMode | null>(null);
  const [saving, setSaving] = useState(false);
  const loosening = loosensSellMode(read.mode, choice);
  const blockLocked = !access.blockUnlocked && read.mode !== "block";
  // A queued save can't finish offline, so it doesn't hold the sheet open.
  const locked = saving && !offline;

  // The live policy moved past what the sheet read (adjusted during render, not in an effect).
  if (!saving && access.policyRevision !== read.revision) catchUp();

  /**
   * Take the live mode and revision. A revision that moved without the mode (a purchasing policy save
   * on the same row) keeps the owner's choice; a different mode drops it, and its reason, since both
   * were made against a mode that is gone.
   */
  function catchUp() {
    setRead({ mode: access.sellMode, revision: access.policyRevision, units: access.countRecountUnits, digest: access.morningDigest });
    if (failure?.stale) setFailure(null);
    if (access.countRecountUnits !== read.units) setUnitsText(String(access.countRecountUnits));
    if (access.morningDigest !== read.digest) setDigest(access.morningDigest);
    if (access.sellMode === read.mode) return;
    setChoice(access.sellMode);
    setReason("");
    setMissing(false);
    setChangedTo(access.sellMode);
  }

  async function save() {
    if (saving || offline || !unitsValid || (!modeChanged && !ruleChanged && !digestChanged)) return;
    const why = reason.trim();
    if (loosening && !why) {
      setMissing(true);
      return;
    }
    setSaving(true);
    setFailure(null);
    // Up to three saves on the policy row, in order: when a later one fails, say which ones stuck.
    let modeSaved = false;
    let ruleSaved = false;
    try {
      let revision = read.revision;
      // The sheet reads its own saves, so the live update isn't taken for someone else's.
      let saved = read;
      if (modeChanged) {
        revision = await setStockMode({ branchId, sellMode: choice, expectedRevision: revision, ...(loosening ? { reason: why } : {}) });
        modeSaved = true;
        saved = { ...saved, mode: choice, revision };
        setRead(saved);
      }
      if (ruleChanged) {
        revision = await setCountRule({ branchId, units: units.value, expectedRevision: revision });
        ruleSaved = true;
        saved = { ...saved, revision, units: units.value };
        setRead(saved);
      }
      if (digestChanged) {
        revision = await setMorningDigest({ branchId, enabled: digest, expectedRevision: revision });
        setRead({ ...saved, revision, digest });
      }
      onSaved(savedMessage());
      onClose();
    } catch (err) {
      const failed = failureOf(err);
      setFailure({ ...failed, message: partSavedMessage(modeSaved, ruleSaved) ?? failed.message });
    } finally {
      setSaving(false);
    }
  }

  /** The toast after a save: the one change that was made, or all of them. */
  function savedMessage() {
    const branch = branchName;
    const count = units.kind === "value" ? units.value : 0;
    if (digestChanged && (modeChanged || ruleChanged)) return digestT("allSaved", { branch });
    if (digestChanged) return digestT(digest ? "savedOn" : "savedOff", { branch });
    if (modeChanged && ruleChanged) return countT("rule.bothSaved", { branch, state: t(choice), count });
    if (modeChanged) return t("saved", { branch, state: t(choice) });
    return countT("rule.saved", { branch, count });
  }

  /** When a later save failed after an earlier one stuck: what is saved and what isn't. Null when nothing saved. */
  function partSavedMessage(modeSaved: boolean, ruleSaved: boolean) {
    const branch = branchName;
    if (modeSaved && ruleChanged && !ruleSaved) {
      return digestChanged ? digestT("ruleAndDigestUnsaved", { branch, state: t(choice) })
        : countT("rule.partSaved", { branch, state: t(choice), count: read.units });
    }
    return modeSaved || ruleSaved ? digestT("partSaved", { branch }) : null;
  }

  function failureOf(err: unknown) {
    const { message, payload } = parseStockError(err, commerce("rules.couldNotSave"));
    // A stale revision keeps the server's words: "This branch policy changed. Reload and try again."
    if (payload?.code === "STALE_STOCK_POLICY") return { message, stale: true };
    const refusal = commerceRefusal(err);
    const copy: CommerceCopy = { t: commerce as unknown as CommerceCopy["t"], money: (satang) => formatMoney(satang), date: (at) => staffDate(at) };
    return { message: refusal ? refusalText(refusal, copy) : message, stale: false };
  }

  function reload() {
    catchUp();
    setFailure(null);
  }

  return (
    <EditorSheet
      open
      onClose={() => { if (!locked) onClose(); }}
      header={
        <>
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("description", { branch: branchName })}</SheetDescription>
        </>
      }
    >
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 py-4 sm:px-6" data-testid="stock-settings">
        {offline ? <Callout tone="warning" role="status">{t("offlineSheet")}</Callout> : null}
        {changedTo ? <Callout tone="warning" role="status">{t("changedElsewhere", { state: t(changedTo) })}</Callout> : null}
        {failure ? (
          <Callout
            tone="danger"
            role="alert"
            action={failure.stale ? <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={reload}>{t("reload")}</Button> : undefined}
          >
            {failure.message}
          </Callout>
        ) : null}
        <section className="grid gap-2" aria-labelledby="stock-mode-picker">
          <h3 id="stock-mode-picker" className="text-sm font-semibold">{t("picker")}</h3>
          <ToggleGroup<StockSellMode>
            aria-labelledby="stock-mode-picker"
            aria-describedby={blockLocked ? "stock-mode-help stock-mode-lock" : "stock-mode-help"}
            value={choice}
            onValueChange={(next) => { setChoice(next); setMissing(false); setFailure(null); setChangedTo(null); }}
            className="w-full"
          >
            {MODES.map((mode) => (
              <ToggleGroupItem
                key={mode}
                value={mode}
                disabled={saving || (mode === "block" && blockLocked)}
                className="min-h-11 flex-auto text-sm disabled:cursor-not-allowed disabled:opacity-45"
              >
                {mode === "block" && blockLocked ? <Lock aria-hidden className="size-3.5" /> : null}
                {t(mode)}
                {mode === read.mode ? <span className="text-xs font-normal opacity-70">· {t("current")}</span> : null}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p id="stock-mode-help" className="text-sm text-muted-foreground">{t(`detail.${choice}`)}</p>
          {blockLocked ? (
            <p id="stock-mode-lock" className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm" data-testid="stock-mode-locked">
              <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {t("blockLocked", { branch: branchName })}
            </p>
          ) : null}
        </section>
        {choice === "off" && read.mode !== "off" ? (
          <p className="text-sm text-amber-700 dark:text-amber-300">{t("offWarning", { branch: branchName })}</p>
        ) : null}
        {loosening ? (
          <ReasonField
            label={t("reasonLabel")}
            value={reason}
            onChange={(value) => { setReason(value); setMissing(false); }}
            chips={[t("reasons.outOfDate"), t("reasons.busyEvent")]}
            placeholder={t("reasonPlaceholder")}
            maxLength={STOCK_MODE_REASON_MAX}
            disabled={saving}
            error={missing ? commerce("refusals.reasonRequired") : null}
            className="[&_button]:min-h-11 [&_input]:min-h-11"
          />
        ) : null}
        <section className="grid gap-2" aria-labelledby="count-rule-label">
          <h3 id="count-rule-label" className="text-sm font-semibold">{countT("rule.title")}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="count-rule"
              inputMode="numeric"
              autoComplete="off"
              aria-labelledby="count-rule-label"
              aria-describedby={unitsValid ? "count-rule-help" : "count-rule-help count-rule-error"}
              aria-invalid={unitsValid ? undefined : true}
              value={unitsText}
              disabled={saving}
              onChange={(event) => { setUnitsText(event.target.value); setFailure(null); }}
              className="min-h-11 w-28 text-center tabular-nums"
            />
            <span className="text-sm">{countT("rule.unitsOrMore")}</span>
          </div>
          <p id="count-rule-help" className="text-sm text-muted-foreground">{countT("rule.help")}</p>
          {unitsValid ? null : <p id="count-rule-error" role="alert" className="text-sm text-destructive">{countT("rule.invalid")}</p>}
        </section>
        <section className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3" aria-labelledby="stock-digest-label">
          <div className="grid min-w-0 gap-0.5">
            <h3 className="text-sm font-semibold">
              <label id="stock-digest-label" htmlFor="stock-digest">{digestT("title")}</label>
            </h3>
            <p id="stock-digest-help" className="text-sm text-muted-foreground">{digestT("help", { branch: branchName })}</p>
            {audience === undefined ? null : (
              <p id="stock-digest-audience" className="text-sm text-muted-foreground">
                {!audience.emailConfigured ? digestT("emailOff")
                  : audience.count ? digestT("audience", { count: audience.count }) : digestT("noAudience", { branch: branchName })}
              </p>
            )}
          </div>
          <Switch
            id="stock-digest"
            checked={digest}
            onCheckedChange={(next) => { setDigest(next); setFailure(null); }}
            disabled={saving}
            aria-labelledby="stock-digest-label"
            aria-describedby={audience === undefined ? "stock-digest-help" : "stock-digest-help stock-digest-audience"}
          />
          <Disclosure className="col-span-2" label={digestT("today")} lazy="while-open"><DigestToday branchId={branchId} /></Disclosure>
        </section>
        <HistoryDisclosure label={t("history")}>
          <RecordHistoryPanel entityType="stockBranchPolicy" entityId={branchId} title={t("history")} />
        </HistoryDisclosure>
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <Button type="button" variant="ghost" className="min-h-11" disabled={locked} onClick={onClose}>{t("cancel")}</Button>
        <Button type="button" className="min-h-11" disabled={saving || offline || !unitsValid || (!modeChanged && !ruleChanged && !digestChanged)} onClick={() => void save()}>
          {saving ? <Spinner label={t("save")} className="text-current" /> : null}
          {t("save")}
        </Button>
      </div>
    </EditorSheet>
  );
}
