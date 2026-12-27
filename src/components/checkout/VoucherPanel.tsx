import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Printer } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/shared/format/errors";
import { editReasons } from "convex/shared/commerce/reasons";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { addDays } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { amountInput } from "./checkout-ui";
import { useCommerceCopy } from "./commerce-copy";
import { newAttemptKey } from "./pay-desk";
import { GiftSlip, type GiftSlipData } from "./GiftSlip";

type Voucher = NonNullable<FunctionReturnType<typeof api.pos.vouchers.detail>>;
type Kind = Voucher["edits"][number]["kind"];
type Reason = (typeof editReasons)[number];
type EditInput = FunctionArgs<typeof api.pos.commands.adjust.adjust>["input"];

/** Each edit's button, its likely reason (staff can change it) and the line that says what it does. */
const EDITS: Record<Kind, { label: string; reason: Reason; help?: string }> = {
  rename: { label: "edits.name", reason: "spellingCorrection" },
  extend: { label: "edits.extend", reason: "guestRequest" },
  pause: { label: "edits.pause", reason: "healthPause", help: "edits.pauseHelp" },
  resume: { label: "edits.resume", reason: "guestRequest" },
  addGoodwill: { label: "edits.goodwillTitle", reason: "serviceRecovery", help: "edits.goodwillHelp" },
  removeGoodwill: { label: "edits.removeGoodwill", reason: "staffMistake" },
  reissue: { label: "edits.reissueCode", reason: "lostCode", help: "edits.reissueHelp" },
  disable: { label: "edits.disableVoucher", reason: "lostCode", help: "edits.disableHelp" },
  shorten: { label: "edits.shortenDate", reason: "guestRequest" },
};
const STATE = { active: "statusActive", paused: "statusPaused", expired: "statusExpired", disabled: "statusDisabled", usedUp: "statusUsedUp", held: "statusHeld" } as const satisfies Record<Voucher["state"], string>;

/**
 * One sold gift voucher: what is left, until when, whose it is, its slip, and the changes this person may make. A change
 * that needs a manager is sent to one. The full code shows on the slip only.
 */
export default function VoucherPanel({ voucherId, showSlip = false }: { voucherId: Id<"vouchers">; showSlip?: boolean }) {
  const copy = useCommerceCopy();
  const { t, money, date } = copy;
  const voucher = useQuery(api.pos.vouchers.detail, { voucherId });
  const openSlip = useMutation(api.pos.vouchers.openSlip);
  const [editing, setEditing] = useState<Kind | null>(null);
  const [slip, setSlip] = useState<{ data: GiftSlipData; note?: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function show(note?: string) {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      setSlip({ data: await openSlip({ voucherId }), note });
    } catch (failure) {
      setError(errorText(failure, t("vouchers.loadFailed")));
    } finally {
      setOpening(false);
    }
  }
  // Opened by "Gift slip" on a receipt: straight to the slip, once, when this person may still open it.
  const asked = useRef(showSlip);
  const slipReady = voucher?.slip ?? false;
  const showNow = useEffectEvent(() => { void show(); });
  useEffect(() => {
    if (!asked.current || !slipReady) return;
    asked.current = false;
    showNow();
  }, [slipReady]);

  if (voucher === undefined) return <Spinner label={t("vouchers.loading")} />;
  if (voucher === null) return <p className="text-sm text-muted-foreground">{t("vouchers.unavailable")}</p>;
  const edit = editing && voucher.edits.find((item) => item.kind === editing);
  const facts = [
    voucher.goodwill && voucher.paid ? t("vouchers.paidAndGoodwill", { paid: money(voucher.paid), goodwill: money(voucher.goodwill) }) : voucher.goodwill ? t("approvals.goodwill", { amount: money(voucher.goodwill) }) : null,
    voucher.lost ? t("vouchers.unusedAtEnd", { amount: money(voucher.lost) }) : null,
    voucher.expiresAt === null ? t("vouchers.noExpiry") : t("vouchers.validUntil", { date: date(lastUsableAt(voucher.expiresAt)) }),
    voucher.guest ?? voucher.name ? t("vouchers.forName", { name: [voucher.guest?.name, voucher.name].filter(Boolean).join(" · ") }) : null,
    voucher.branchName ? t("vouchers.useAt", { branch: voucher.branchName }) : null,
    t("vouchers.soldOn", { date: date(voucher.soldAt) }),
  ].filter((fact) => fact !== null);
  return (
    <section aria-label={t("vouchers.onOrder", { code: voucher.maskedCode })} className="grid gap-3" data-testid="voucher-panel">
      <div className="grid gap-1 rounded-xl bg-muted/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="font-sans text-2xl font-semibold tabular-nums">{t("vouchers.balanceLeft", { amount: money(voucher.paid + voucher.goodwill) })}</p>
          <Badge variant={voucher.state === "active" ? "secondary" : "outline"}>{t(`vouchers.${STATE[voucher.state]}`)}</Badge>
        </div>
        <p className="font-mono text-sm">{voucher.maskedCode}</p>
        <ul className="grid gap-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
      </div>
      {notice ? <p role="status" className="text-sm font-medium">{notice}</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {edit ? (
        <EditForm key={edit.kind} voucher={voucher} edit={edit} onClose={() => setEditing(null)} onDone={(result) => {
          setEditing(null);
          setNotice(t(result === "sent" ? "edits.sentToManager" : "edits.applied"));
          if (result === "applied" && edit.kind === "reissue") void show(t("vouchers.newSlip"));
        }} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {voucher.slip ? <Button type="button" className="h-11" disabled={opening} onClick={() => void show()}>{opening ? <Spinner label={t("vouchers.loading")} className="text-current" /> : <Printer aria-hidden className="size-4" />}{t("buttons.giftSlip")}</Button> : null}
          {voucher.edits.map(({ kind }) => (
            <Button key={kind} type="button" variant="outline" className="h-11" onClick={() => { setEditing(kind); setNotice(""); setError(""); }}>{t(EDITS[kind].label)}</Button>
          ))}
        </div>
      )}
      {slip ? <GiftSlip slip={slip.data} note={slip.note} onClose={() => setSlip(null)} /> : null}
    </section>
  );
}

function EditForm({ voucher, edit, onClose, onDone }: { voucher: Voucher; edit: Voucher["edits"][number]; onClose: () => void; onDone: (result: "applied" | "sent") => void }) {
  const { t, money, date } = useCommerceCopy();
  const id = useId();
  const adjust = useMutation(api.pos.commands.adjust.adjust);
  const { kind } = edit;
  // The voucher as it was when the form opened: a change made elsewhere meanwhile is refused, never overwritten.
  const [revision] = useState(voucher.revision);
  // One key for one form, so a retry after a lost answer changes the voucher once.
  const [clientKey] = useState(newAttemptKey);
  const [text, setText] = useState(kind === "rename" ? voucher.name ?? "" : "");
  const [consent, setConsent] = useState("");
  const [reasonCode, setReason] = useState<Reason>(EDITS[kind].reason);
  const [reasonText, setReasonText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dated = kind === "extend" || kind === "shorten", goodwill = kind === "addGoodwill" || kind === "removeGoodwill";
  const today = resortTodayIso();
  const lastDay = voucher.expiresAt === null ? null : resortTodayIso(lastUsableAt(voucher.expiresAt));
  const later = lastDay && lastDay >= today ? addDays(lastDay, 1) : today;
  const amount = parseMoneyInput(text) || 0;
  const input: EditInput | null = dated ? (text ? { lastDay: text, ...(kind === "shorten" && consent.trim() ? { consent: consent.trim() } : {}) } : null)
    : goodwill ? (amount > 0 ? { amount } : null) : kind === "rename" ? { name: text } : {};
  const ready = input !== null && (reasonCode !== "other" || reasonText.trim()) && (kind !== "shorten" || consent.trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !ready || !input) return;
    setSaving(true);
    setError("");
    try {
      const result = await adjust({
        target: { targetType: "voucher", targetId: voucher.voucherId }, kind, input, expectedRevision: revision, clientKey,
        reasonCode, ...(reasonText.trim() ? { reasonText: reasonText.trim() } : {}),
      });
      onDone(result.status === "applied" ? "applied" : "sent");
    } catch (failure) {
      setError(errorText(failure, t("edits.failed")));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-3 rounded-xl border border-border p-4" aria-label={t(EDITS[kind].label)} data-testid="voucher-edit">
      <h3 className="font-semibold">{t(EDITS[kind].label)}</h3>
      {EDITS[kind].help ? <p className="text-sm text-muted-foreground">{t(EDITS[kind].help)}</p> : null}
      {kind === "extend" && voucher.lost ? <p className="text-sm text-muted-foreground">{t("edits.bringBack", { amount: money(voucher.lost) })}</p> : null}
      {dated ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-day`}>{t("edits.newLastDay")}</Label>
          <DatePicker id={`${id}-day`} className="h-11" yearSelect value={text} onValueChange={setText} disabled={saving}
            min={kind === "extend" ? later : today} max={kind === "extend" ? addDays(today, VOUCHER_SALE.maxDays) : lastDay ? addDays(lastDay, -1) : undefined} />
          {voucher.expiresAt === null ? null : <p className="text-xs text-muted-foreground">{t("vouchers.validUntil", { date: date(lastUsableAt(voucher.expiresAt)) })}</p>}
          {voucher.state === "paused" ? <p className="text-xs text-muted-foreground">{t("edits.pausedDayMoves")}</p> : null}
        </div>
      ) : goodwill || kind === "rename" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-text`}>{t(goodwill ? "edits.goodwillAmount" : "edits.name")}</Label>
          <Input id={`${id}-text`} className="h-11" autoFocus autoComplete="off" disabled={saving} value={text} maxLength={goodwill ? 12 : VOUCHER_SALE.nameMax} inputMode={goodwill ? "decimal" : undefined}
            onChange={(event) => setText(goodwill ? amountInput(event.target.value) : event.target.value)} />
        </div>
      ) : null}
      {kind === "shorten" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-consent`}>{t("edits.agreement")}</Label>
          <Input id={`${id}-consent`} className="h-11" autoComplete="off" maxLength={300} disabled={saving} value={consent} onChange={(event) => setConsent(event.target.value)} />
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-reason`}>{t("edits.reason")}</Label>
        <SelectField id={`${id}-reason`} className="h-11" disabled={saving} value={reasonCode} onValueChange={(value) => setReason(value as Reason)}
          options={editReasons.map((reason) => ({ value: reason, label: t(`edits.reasons.${reason}`) }))} />
      </div>
      {reasonCode === "other" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-other`}>{t("edits.reasonOtherText")}</Label>
          <Input id={`${id}-other`} className="h-11" autoComplete="off" maxLength={300} disabled={saving} value={reasonText} onChange={(event) => setReasonText(event.target.value)} />
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>{t("edits.back")}</Button>
        <Button type="submit" variant={kind === "disable" ? "destructive" : "default"} className="h-11" disabled={saving || !ready}>
          {saving ? <Spinner label={t("edits.save")} className="text-current" /> : null}{t(edit.route === "approval" ? "buttons.askManager" : "edits.save")}
        </Button>
      </div>
    </form>
  );
}
