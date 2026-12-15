import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, ChoiceGroup, EditorSheet, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { ExpiredLotsBoundary } from "./ExpiredLotsCard";
import { createOperationKey, parseStockError } from "./stock-format";

export type LotCorrectionPreview = FunctionReturnType<typeof api.commerce.stockLots.previewLotCorrection>;
export type LotDetails = LotCorrectionPreview["details"];
type CorrectLotArgs = FunctionArgs<typeof api.commerce.stockLots.correctLot>;
export type LotReason = CorrectLotArgs["reasonCode"];
type Translate = ReturnType<typeof useTranslations<"Commerce.stock.lots">>;

const REASONS: readonly LotReason[] = ["typed_wrong", "supplier_changed", "other"];
const CODE_LIMIT = 80;

/** What the sheet shows instead of saving: a lot changed meanwhile (reload), or a refusal to read. */
type Refusal = { kind: "stale"; by?: string; at?: number; current?: LotDetails } | { kind: "message"; text: string };

/** The lot names the sheets need from wherever they open. */
export type LotLabel = { lotId: Id<"stockLots">; code: string; productName?: string; label?: string };
const productOf = (lot: Pick<LotLabel, "productName" | "label">) => [lot.productName, lot.label].filter(Boolean).join(" · ");

const dayOf = (ms: number) => resortMidnight(resortTodayIso(ms));

/** "Expiry: 30 Nov 2026 → 30 Nov 2027", one line per detail that differs. */
export function detailChanges(t: Translate, before: LotDetails, after: LotDetails) {
  const date = (ms: number | undefined) => (ms === undefined ? "—" : staffDate(ms));
  const lines: { label: string; before: string; after: string }[] = [];
  if (before.code !== after.code) lines.push({ label: t("correct.code"), before: before.code, after: after.code });
  if ((before.supplierCode ?? "") !== (after.supplierCode ?? "")) {
    lines.push({ label: t("correct.supplierCode"), before: before.supplierCode || "—", after: after.supplierCode || "—" });
  }
  if (before.expiresAt !== after.expiresAt) lines.push({ label: t("correct.expiry"), before: date(before.expiresAt), after: date(after.expiresAt) });
  if (before.receivedAt !== after.receivedAt) lines.push({ label: t("correct.arrived"), before: date(before.receivedAt), after: date(after.receivedAt) });
  return lines.map((line) => t("correct.change", line));
}

/**
 * Units held past a new expiry: an earlier date must not stop them selling while their hold still needs the lot.
 * A lot only serves a hold that ends before the lot expires.
 */
function heldPast(preview: LotCorrectionPreview, expiresAt: number) {
  if (expiresAt >= preview.details.expiresAt) return 0;
  return preview.holds.reduce((sum, hold) => sum + (hold.expiresAt >= expiresAt ? hold.quantity : 0), 0);
}

function currentDetails(value: unknown): LotDetails | undefined {
  const row = value as Partial<LotDetails> | undefined;
  return row && typeof row.code === "string" && typeof row.expiresAt === "number" ? (row as LotDetails) : undefined;
}

/** Turns a refusal from correctLot into what the sheet shows. Field-level checks the sheet runs itself come back the same way. */
function refusalFor(t: Translate, cause: unknown, code: string): Refusal {
  const { payload, message } = parseStockError(cause, t("errors.failed"));
  const data = (payload ?? {}) as Record<string, unknown>;
  switch (payload?.code) {
    case "STALE_STOCK_LOT_DETAILS":
      return {
        kind: "stale", by: typeof data.changedBy === "string" ? data.changedBy : undefined,
        at: typeof data.changedAt === "number" ? data.changedAt : undefined, current: currentDetails(data.current),
      };
    case "LOT_CODE_TAKEN":
      return { kind: "message", text: t("errors.codeTaken", { code: typeof data.lotCode === "string" ? data.lotCode : code }) };
    case "INVALID_STOCK_LOT":
      return { kind: "message", text: t("errors.codeRequired") };
    case "LOT_EXPIRY_BEFORE_ARRIVAL":
      return { kind: "message", text: t("errors.beforeArrival", { date: typeof data.arrivedAt === "number" ? staffDate(data.arrivedAt) : "" }) };
    case "LOT_ARRIVAL_IN_FUTURE":
      return { kind: "message", text: t("errors.arrivalFuture") };
    case "STOCK_LOT_HELD":
      return { kind: "message", text: t("errors.held", { count: typeof data.units === "number" ? data.units : 1 }) };
    case "STOCK_LOT_ELSEWHERE":
      return { kind: "message", text: t("errors.notAllowed", { code, branch: typeof data.branch === "string" ? data.branch : "" }) };
    case "STOCK_REASON_REQUIRED":
      return { kind: "message", text: t("errors.reasonRequired") };
    case "STOCK_LOT_NO_CHANGE":
      return { kind: "message", text: t("errors.noChange") };
    case "STOCK_LOT_UNIDENTIFIED":
      return { kind: "message", text: t("errors.unidentified") };
    default:
      return { kind: "message", text: message };
  }
}

/** Saves a correction. The request key stays the same while the details do, so a retry never saves twice. */
function useCorrectLot(branchId: Id<"branches">, lotId: Id<"stockLots">) {
  const correct = useMutation(api.commerce.stockLots.correctLot);
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  return (args: Omit<CorrectLotArgs, "branchId" | "lotId" | "operationKey">) => {
    const fingerprint = JSON.stringify(args);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, key: createOperationKey("lot-correction") };
    return correct({ branchId, lotId, operationKey: pending.current.key, ...args });
  };
}

/** The preview pinned when the sheet opens: the save sends these details back, so a change in between is refused. */
function usePinnedPreview(branchId: Id<"branches">, lotId: Id<"stockLots">) {
  const live = useQuery(api.commerce.stockLots.previewLotCorrection, { branchId, lotId });
  const [pinned, setPinned] = useState<LotCorrectionPreview | null>(null);
  if (pinned === null && live) setPinned(live);
  return { pinned, reload: () => live && setPinned(live), canReload: Boolean(live) };
}

function ReasonPicker({ reason, onReason, text, onText, error }: {
  reason: LotReason | "";
  onReason: (reason: LotReason) => void;
  text: string;
  onText: (text: string) => void;
  error: string;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const errorId = error ? "lot-correction-reason-error" : undefined;
  return (
    <div className="grid gap-3">
      <ChoiceGroup<LotReason | "">
        name="lot-correction-reason"
        label={t("why")}
        value={reason}
        columns="grid-cols-3"
        describedBy={errorId}
        onChange={(next) => next && onReason(next)}
        options={REASONS.map((value) => ({ value, label: t(`reasons.${value}`) }))}
      />
      {reason === "other" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="lot-correction-text">{t("whatHappened")}</Label>
          <Input id="lot-correction-text" value={text} maxLength={500} aria-invalid={Boolean(error)} aria-describedby={errorId}
            onChange={(event) => onText(event.target.value)} />
        </div>
      ) : null}
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

/** An error under its field; `id` is what the field's aria-describedby points to. */
function FieldError({ id, children }: { id: string | undefined; children: ReactNode }) {
  if (!id || !children) return null;
  return <p id={id} role="alert" className="text-sm font-medium text-destructive">{children}</p>;
}

/** Who changed the lot and what, against the details this sheet showed. */
function StaleNotice({ refusal, shown, onReload, canReload }: {
  refusal: Extract<Refusal, { kind: "stale" }>;
  shown: LotDetails;
  onReload: () => void;
  canReload: boolean;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const changes = refusal.current ? detailChanges(t, shown, refusal.current) : [];
  return (
    <Callout tone="warning" role="alert"
      title={refusal.by && refusal.at !== undefined ? t("errors.staleTitle", { name: refusal.by, time: staffDateTime(refusal.at) }) : t("errors.staleTitleUnknown")}
      action={<Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={!canReload} onClick={onReload}>{t("errors.reload")}</Button>}>
      {changes.map((line) => <span key={line} className="block font-medium">{line}</span>)}
      {t("errors.staleBody")}
    </Callout>
  );
}

/** Why this person can't change the lot: not a lead here, not a lead where it also has stock, or the placeholder lot. */
function BlockedNotice({ preview, fixDate }: { preview: LotCorrectionPreview; fixDate?: boolean }) {
  const t = useTranslations("Commerce.stock.lots");
  const text = preview.blocked === "unidentified" ? t("errors.unidentified")
    : preview.blocked === "otherBranch" ? t("errors.notAllowed", { code: preview.details.code, branch: preview.blockedBranch ?? "" })
    : fixDate ? t("fix.receiverOnly") : t("correct.viewOnly");
  return <Callout tone="info" title={fixDate ? t("fix.notAllowedTitle") : undefined}>{text}</Callout>;
}

/** "L-0412 also has 3 units at Beach shop." for each other branch, then why the change applies there too. */
function OtherBranches({ preview }: { preview: LotCorrectionPreview }) {
  const t = useTranslations("Commerce.stock.lots");
  const others = preview.branches.filter((branch) => !branch.here);
  if (!others.length) return null;
  return (
    <Callout tone="info">
      {others.map((branch) => (
        <span key={branch.branchId} className="block">{t("alsoAt", { code: preview.details.code, count: branch.onHand, branch: branch.name })}</span>
      ))}
      <span className="block">{t("appliesEverywhere")}</span>
    </Callout>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium text-foreground">{children}</dd>
    </div>
  );
}

/**
 * Phone sheet for the date on an expired lot: pick the date printed on the box and a reason (Typed wrong is already
 * picked on lots that look typed wrong). The date changes at every branch holding the lot.
 */
export function FixExpirySheet({ branchId, lot, likelyTypedWrong, onClose, onSaved }: {
  branchId: Id<"branches">;
  lot: LotLabel;
  likelyTypedWrong: boolean;
  onClose: () => void;
  onSaved: (result: { sellsAgain: boolean }) => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const [busy, setBusy] = useState(false);
  const header = (
    <>
      <SheetTitle>{t("fix.title")}</SheetTitle>
      <SheetDescription>{t("fix.description", { product: productOf(lot), code: lot.code })}</SheetDescription>
    </>
  );
  return (
    <EditorSheet open onClose={busy ? () => undefined : onClose} header={header}>
      <div data-testid="fix-expiry" className="flex min-h-0 flex-1 flex-col">
        <ExpiredLotsBoundary resetKey={lot.lotId}>
          <FixExpiryBody branchId={branchId} lot={lot} likelyTypedWrong={likelyTypedWrong} onClose={onClose} onSaved={onSaved} onBusy={setBusy} />
        </ExpiredLotsBoundary>
      </div>
    </EditorSheet>
  );
}

function FixExpiryBody({ branchId, lot, likelyTypedWrong, onClose, onSaved, onBusy }: {
  branchId: Id<"branches">;
  lot: LotLabel;
  likelyTypedWrong: boolean;
  onClose: () => void;
  onSaved: (result: { sellsAgain: boolean }) => void;
  onBusy: (busy: boolean) => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const { pinned, reload, canReload } = usePinnedPreview(branchId, lot.lotId);
  const save = useCorrectLot(branchId, lot.lotId);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState<LotReason | "">(likelyTypedWrong ? "typed_wrong" : "");
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  /** The moment the sheet opened: whether a date has passed is judged against it. */
  const [now] = useState(() => Date.now());

  if (pinned === null) return <SkeletonRows label={t("fix.title")} rows={3} />;
  const preview = pinned;
  const details = preview.details;
  if (!preview.canCorrect) {
    return (
      <SheetForm onSubmit={(event) => event.preventDefault()} onCancel={onClose} saving={false} error="" submitLabel="" readOnly compact>
        <BlockedNotice preview={preview} fixDate />
      </SheetForm>
    );
  }

  const iso = date || resortTodayIso(details.expiresAt);
  const expiresAt = resortMidnight(iso);
  const same = iso === resortTodayIso(details.expiresAt);
  // Checked once a date is picked, so a lot whose wrong date is before its arrival opens on the hint.
  const beforeArrival = !same && details.receivedAt !== undefined && expiresAt < dayOf(details.receivedAt);
  const held = same ? 0 : heldPast(preview, expiresAt);
  // Every branch holding the lot, this one included if it has any.
  const branches = preview.branches.length;
  const reasonMissing = !reason || (reason === "other" && !text.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    if (same || beforeArrival || held || reasonMissing || !reason) return;
    setSaving(true);
    onBusy(true);
    setRefusal(null);
    try {
      const result = await save({
        expected: details, changes: { expiresAt }, reasonCode: reason, ...(reason === "other" ? { reason: text.trim() } : {}),
      });
      onSaved({ sellsAgain: result.sellsAgain });
    } catch (cause) {
      setRefusal(refusalFor(t, cause, details.code));
    } finally {
      setSaving(false);
      onBusy(false);
    }
  }

  return (
    <SheetForm onSubmit={(event) => void submit(event)} onCancel={onClose} saving={saving} compact
      error={refusal?.kind === "message" ? refusal.text : ""}
      submitLabel={branches > 1 ? t("fix.saveAll", { count: branches }) : t("fix.save")}
      submitDisabled={same || beforeArrival || held > 0 || refusal?.kind === "stale"}>
      {refusal?.kind === "stale" ? (
        <StaleNotice refusal={refusal} shown={details} canReload={canReload} onReload={() => {
          reload();
          setDate("");
          setRefusal(null);
          setSubmitted(false);
        }} />
      ) : null}
      <dl>
        <Fact label={t("fix.expiryNow")}>{staffDate(details.expiresAt)}</Fact>
        {details.receivedAt !== undefined ? <Fact label={t("fix.arrived")}>{staffDate(details.receivedAt)}</Fact> : null}
      </dl>
      <div className="grid gap-1.5">
        <Label htmlFor="fix-expiry-date">{t("fix.dateLabel")}</Label>
        <DatePicker id="fix-expiry-date" value={iso} onValueChange={(value) => {
          setDate(value);
          setRefusal(null);
        }} aria-invalid={beforeArrival || held > 0} aria-describedby={beforeArrival || held ? "fix-expiry-date-error" : undefined} />
        {beforeArrival ? (
          <FieldError id="fix-expiry-date-error">{t("errors.beforeArrival", { date: staffDate(details.receivedAt!) })}</FieldError>
        ) : held ? (
          <FieldError id="fix-expiry-date-error">{t("errors.held", { count: held })}</FieldError>
        ) : same ? (
          <p className="text-sm text-muted-foreground">{t("fix.dateHint")}</p>
        ) : expiresAt <= now ? (
          <p className="text-sm text-amber-800 dark:text-amber-200">{t("fix.stillPast")}</p>
        ) : details.expiresAt <= now && preview.here.free > 0 ? (
          <p className="text-sm text-emerald-700 dark:text-emerald-300">{t("fix.sellsAgain", { count: preview.here.free })}</p>
        ) : null}
      </div>
      <OtherBranches preview={preview} />
      <ReasonPicker reason={reason} onReason={setReason} text={text} onText={setText}
        error={submitted && reasonMissing ? t("errors.reasonRequired") : ""} />
    </SheetForm>
  );
}

type Draft = { code: string; supplierCode: string; expiry: string; arrived: string };
const draftOf = (details: LotDetails): Draft => ({
  code: details.code, supplierCode: details.supplierCode ?? "", expiry: resortTodayIso(details.expiresAt),
  arrived: details.receivedAt === undefined ? "" : resortTodayIso(details.receivedAt),
});

/** The fields a draft changes. Dates compare by day, so an unchanged arrival time is never sent as a change. */
function changesOf(details: LotDetails, draft: Draft) {
  const original = draftOf(details);
  const changes: CorrectLotArgs["changes"] = {};
  if (draft.code.trim() !== details.code) changes.code = draft.code.trim();
  if (draft.supplierCode.trim() !== original.supplierCode) changes.supplierCode = draft.supplierCode.trim();
  if (draft.expiry && draft.expiry !== original.expiry) changes.expiresAt = resortMidnight(draft.expiry);
  if (draft.arrived && draft.arrived !== original.arrived) changes.receivedAt = resortMidnight(draft.arrived);
  return changes;
}

/**
 * Correct a lot's code, supplier code, expiry or arrival from the lot panel. The before → after builds as staff type,
 * so Save saves at once; a confirm comes first only when the change also applies at another branch.
 */
export function CorrectLotSheet({ branchId, branchName, lot, editable = true, onClose, onSaved }: {
  branchId: Id<"branches">;
  branchName: string;
  lot: LotLabel;
  /** Whether the opener expects a correction; the lot's preview decides once it loads. */
  editable?: boolean;
  onClose: () => void;
  onSaved: (changed: number) => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const [busy, setBusy] = useState(false);
  const [canCorrect, setCanCorrect] = useState(editable);
  const header = (
    <>
      <SheetTitle>{t(canCorrect ? "correct.title" : "correct.viewTitle", { code: lot.code })}</SheetTitle>
      <SheetDescription>{productOf(lot)}</SheetDescription>
    </>
  );
  return (
    <EditorSheet open onClose={busy ? () => undefined : onClose} header={header}>
      <div data-testid="correct-lot" className="flex min-h-0 flex-1 flex-col">
        <ExpiredLotsBoundary resetKey={lot.lotId}>
          <CorrectLotBody branchId={branchId} branchName={branchName} lot={lot} onClose={onClose} onSaved={onSaved} onBusy={setBusy}
            onLoaded={setCanCorrect} />
        </ExpiredLotsBoundary>
      </div>
    </EditorSheet>
  );
}

function CorrectLotBody({ branchId, branchName, lot, onClose, onSaved, onBusy, onLoaded }: {
  branchId: Id<"branches">;
  branchName: string;
  lot: LotLabel;
  onClose: () => void;
  onSaved: (changed: number) => void;
  onBusy: (busy: boolean) => void;
  /** Tells the sheet whether this person can correct the lot, for its title. */
  onLoaded: (canCorrect: boolean) => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const { pinned, reload, canReload } = usePinnedPreview(branchId, lot.lotId);
  const save = useCorrectLot(branchId, lot.lotId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reason, setReason] = useState<LotReason | "">("");
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [now] = useState(() => Date.now());
  const loaded = pinned?.canCorrect;
  useEffect(() => {
    if (loaded !== undefined) onLoaded(loaded);
  }, [loaded, onLoaded]);

  if (pinned === null) return <SkeletonRows label={t("correct.title", { code: lot.code })} rows={4} />;
  const preview = pinned;
  const details = preview.details;
  const quantity = <p className="text-sm text-muted-foreground">{t("correct.quantity", { count: preview.here.onHand, branch: branchName })}</p>;
  if (!preview.canCorrect) {
    return (
      <SheetForm onSubmit={(event) => event.preventDefault()} onCancel={onClose} saving={false} error="" submitLabel="" readOnly compact>
        <dl>
          <Fact label={t("correct.code")}>{details.code}</Fact>
          <Fact label={t("correct.supplierCode")}>{details.supplierCode ?? "—"}</Fact>
          <Fact label={t("correct.expiry")}>{staffDate(details.expiresAt)}</Fact>
          <Fact label={t("correct.arrived")}>{details.receivedAt === undefined ? t("correct.notRecorded") : staffDate(details.receivedAt)}</Fact>
        </dl>
        {quantity}
        <BlockedNotice preview={preview} />
      </SheetForm>
    );
  }

  const form = draft ?? draftOf(details);
  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...form, ...patch });
    setRefusal(null);
    setConfirming(false);
  };
  const changes = changesOf(details, form);
  const supplierCode = changes.supplierCode === undefined ? details.supplierCode : changes.supplierCode || undefined;
  const receivedAt = changes.receivedAt ?? details.receivedAt;
  const after: LotDetails = {
    code: changes.code ?? details.code, expiresAt: changes.expiresAt ?? details.expiresAt,
    ...(supplierCode === undefined ? {} : { supplierCode }),
    ...(receivedAt === undefined ? {} : { receivedAt }),
  };
  const code = form.code.trim();
  const codeError = !code ? t("errors.codeRequired") : code.length > CODE_LIMIT ? t("errors.codeTooLong") : "";
  const arrivalFuture = changes.receivedAt !== undefined && changes.receivedAt > now;
  const datesChanged = changes.expiresAt !== undefined || changes.receivedAt !== undefined;
  const beforeArrival = datesChanged && after.receivedAt !== undefined && after.expiresAt < dayOf(after.receivedAt);
  const held = changes.expiresAt === undefined ? 0 : heldPast(preview, changes.expiresAt);
  const reasonMissing = !reason || (reason === "other" && !text.trim());
  const changed = Object.keys(changes).length;
  const others = preview.branches.filter((branch) => !branch.here);
  const sellsAgain = changes.expiresAt !== undefined && details.expiresAt <= now && changes.expiresAt > now ? preview.here.free : 0;

  const lines = detailChanges(t, details, after);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    if (codeError || arrivalFuture || beforeArrival || held || reasonMissing || !reason || !changed) return;
    if (others.length && !confirming) {
      setConfirming(true);
      return;
    }
    setSaving(true);
    onBusy(true);
    setRefusal(null);
    try {
      const result = await save({ expected: details, changes, reasonCode: reason, ...(reason === "other" ? { reason: text.trim() } : {}) });
      onSaved(result.changed);
    } catch (cause) {
      setRefusal(refusalFor(t, cause, code));
      setConfirming(false);
    } finally {
      setSaving(false);
      onBusy(false);
    }
  }

  const beforeAfter = (
    <section aria-label={t("correct.beforeAfter")} className="grid gap-1.5">
      <h3 className="text-sm font-medium text-foreground">{t("correct.beforeAfter")}</h3>
      {lines.length ? (
        <ul className="grid gap-1 text-sm">
          {lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      ) : <p className="text-sm text-muted-foreground">{t("correct.noChanges")}</p>}
      {sellsAgain ? <p className="text-sm text-emerald-700 dark:text-emerald-300">{t("fix.sellsAgain", { count: sellsAgain })}</p> : null}
    </section>
  );

  if (confirming) {
    return (
      <SheetForm onSubmit={(event) => void submit(event)} onCancel={() => setConfirming(false)} saving={saving} compact
        error={refusal?.kind === "message" ? refusal.text : ""} submitLabel={t("correct.save")}>
        <p className="font-medium text-foreground">{t("correct.confirmTitle")}</p>
        {beforeAfter}
        <p className="text-sm text-muted-foreground">{t(`reasons.${reason as LotReason}`)}{reason === "other" ? ` · ${text.trim()}` : ""}</p>
        <OtherBranches preview={preview} />
      </SheetForm>
    );
  }

  return (
    <SheetForm onSubmit={(event) => void submit(event)} onCancel={onClose} saving={saving} compact
      error={refusal?.kind === "message" ? refusal.text : ""} submitLabel={t("correct.save")}
      submitDisabled={refusal?.kind === "stale"}>
      {refusal?.kind === "stale" ? (
        <StaleNotice refusal={refusal} shown={details} canReload={canReload} onReload={() => {
          reload();
          setDraft(null);
          setRefusal(null);
          setSubmitted(false);
        }} />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="correct-lot-code">{t("correct.code")}</Label>
          <Input id="correct-lot-code" value={form.code} aria-invalid={submitted && Boolean(codeError)}
            aria-describedby={submitted && codeError ? "correct-lot-code-error" : undefined} onChange={(event) => edit({ code: event.target.value })} />
          <FieldError id="correct-lot-code-error">{submitted && codeError}</FieldError>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="correct-lot-supplier">{t("correct.supplierCode")}</Label>
          <Input id="correct-lot-supplier" value={form.supplierCode} maxLength={CODE_LIMIT} onChange={(event) => edit({ supplierCode: event.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="correct-lot-expiry">{t("correct.expiry")}</Label>
          <DatePicker id="correct-lot-expiry" value={form.expiry} aria-invalid={beforeArrival || held > 0}
            aria-describedby={beforeArrival || held ? "correct-lot-expiry-error" : undefined} onValueChange={(value) => edit({ expiry: value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="correct-lot-arrived">{t("correct.arrived")}</Label>
          <DatePicker id="correct-lot-arrived" value={form.arrived} placeholder={t("correct.notRecorded")} aria-invalid={arrivalFuture}
            aria-describedby={arrivalFuture ? "correct-lot-arrived-error" : undefined} onValueChange={(value) => edit({ arrived: value })} />
        </div>
      </div>
      <FieldError id="correct-lot-expiry-error">
        {beforeArrival ? t("errors.beforeArrival", { date: staffDate(after.receivedAt!) }) : held ? t("errors.held", { count: held }) : null}
      </FieldError>
      <FieldError id="correct-lot-arrived-error">{arrivalFuture && t("errors.arrivalFuture")}</FieldError>
      {quantity}
      {beforeAfter}
      {submitted && !changed ? <p role="alert" className="text-sm font-medium text-destructive">{t("errors.noChange")}</p> : null}
      <OtherBranches preview={preview} />
      <ReasonPicker reason={reason} onReason={setReason} text={text} onText={setText}
        error={submitted && reasonMissing ? t("errors.reasonRequired") : ""} />
    </SheetForm>
  );
}
