import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Printer } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/shared/format/errors";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { VOUCHER_SALE } from "convex/shared/commerce/vouchers";
import { amountInput } from "./checkout-ui";
import { useCommerceCopy } from "./commerce-copy";
import { ConsentField } from "./ConsentField";
import { EditFrame, endOf, LastDayField, type EditInput, type EditReason, type EditResult } from "./BenefitEdit";
import { GiftSlip, type GiftSlipData } from "./GiftSlip";

type Voucher = NonNullable<FunctionReturnType<typeof api.pos.vouchers.detail>>;
type Kind = Voucher["edits"][number]["kind"];

/** Each edit's button, its likely reason (staff can change it) and the line that says what it does. */
const EDITS: Record<Kind, { label: string; reason: EditReason; help?: string }> = {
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
export default function VoucherPanel({ voucherId, showSlip = false, onSlipClosed }: {
  voucherId: Id<"vouchers">; showSlip?: boolean;
  /** The slip that `showSlip` opened was closed: this sheet was only its way in, so it closes too. */
  onSlipClosed?: () => void;
}) {
  const copy = useCommerceCopy();
  const { t, money, date } = copy;
  const voucher = useQuery(api.pos.vouchers.detail, { voucherId });
  const openSlip = useMutation(api.pos.vouchers.openSlip);
  const [editing, setEditing] = useState<Kind | null>(null);
  const [slip, setSlip] = useState<{ data: GiftSlipData; note?: string; only?: boolean } | null>(null);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function show({ note, only }: { note?: string; only?: boolean } = {}) {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      setSlip({ data: await openSlip({ voucherId }), note, only });
    } catch (failure) {
      setError(errorText(failure, t("vouchers.loadFailed")));
    } finally {
      setOpening(false);
    }
  }
  // Opened by "Gift slip" on a receipt: straight to the slip, once, when this person may still open it.
  const asked = useRef(showSlip);
  const slipReady = voucher?.slip ?? false;
  const showNow = useEffectEvent(() => { void show({ only: true }); });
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
    voucher.expiresAt === null ? t("vouchers.noExpiry") : t("vouchers.validUntil", { date: date(lastUsableAt(endOf(voucher)!)) }),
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
      {voucher.slipNeedsManager ? <p className="text-sm text-muted-foreground">{t("vouchers.slipNeedsManager")}</p> : null}
      {edit ? (
        <EditForm key={edit.kind} voucher={voucher} edit={edit} onClose={() => setEditing(null)} onDone={(result) => {
          setEditing(null);
          setNotice(t(result === "sent" ? "edits.sentToManager" : "edits.applied"));
          if (result === "applied" && edit.kind === "reissue") void show({ note: t("vouchers.newSlip") });
        }} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {voucher.slip ? <Button type="button" className="h-11" disabled={opening} onClick={() => void show()}>{opening ? <Spinner label={t("vouchers.loading")} className="text-current" /> : <Printer aria-hidden className="size-4" />}{t("buttons.giftSlip")}</Button> : null}
          {voucher.edits.map(({ kind }) => (
            <Button key={kind} type="button" variant="outline" className="h-11" onClick={() => { setEditing(kind); setNotice(""); setError(""); }}>{t(EDITS[kind].label)}</Button>
          ))}
        </div>
      )}
      {slip ? <GiftSlip slip={slip.data} note={slip.note} onClose={() => { setSlip(null); if (slip.only) onSlipClosed?.(); }} /> : null}
    </section>
  );
}

function EditForm({ voucher, edit, onClose, onDone }: { voucher: Voucher; edit: Voucher["edits"][number]; onClose: () => void; onDone: (result: EditResult) => void }) {
  const { t, money } = useCommerceCopy();
  const id = useId();
  const { kind } = edit;
  const [text, setText] = useState(kind === "rename" ? voucher.name ?? "" : "");
  const [consent, setConsent] = useState("");
  const dated = kind === "extend" || kind === "shorten", goodwill = kind === "addGoodwill" || kind === "removeGoodwill";
  const amount = parseMoneyInput(text) || 0;
  const input: EditInput | null = dated ? (text && (kind === "extend" || consent.trim()) ? { lastDay: text, ...(kind === "shorten" ? { consent: consent.trim() } : {}) } : null)
    : goodwill ? (amount > 0 ? { amount } : null) : kind === "rename" ? { name: text } : {};

  return (
    <EditFrame target={{ targetType: "voucher", targetId: voucher.voucherId }} revision={voucher.revision} kind={kind} route={edit.route} input={input} title={t(EDITS[kind].label)} help={EDITS[kind].help && t(EDITS[kind].help)}
      reason={EDITS[kind].reason} destructive={kind === "disable"} testId="voucher-edit" onClose={onClose} onDone={onDone}>
      {(saving) => (
        <>
          {kind === "extend" && voucher.lost ? <p className="text-sm text-muted-foreground">{t("edits.bringBack", { amount: money(voucher.lost) })}</p> : null}
          {dated ? <LastDayField kind={kind} value={text} onChange={setText} benefit={voucher} maxDays={VOUCHER_SALE.maxDays} disabled={saving} />
            : goodwill || kind === "rename" ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-text`}>{t(goodwill ? "edits.goodwillAmount" : "edits.name")}</Label>
                <Input id={`${id}-text`} className="h-11" autoFocus autoComplete="off" disabled={saving} value={text} maxLength={goodwill ? 12 : VOUCHER_SALE.nameMax} inputMode={goodwill ? "decimal" : undefined}
                  onChange={(event) => setText(goodwill ? amountInput(event.target.value) : event.target.value)} />
              </div>
            ) : null}
          {kind === "shorten" ? <ConsentField value={consent} onChange={setConsent} disabled={saving} /> : null}
        </>
      )}
    </EditFrame>
  );
}
