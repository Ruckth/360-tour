import { api } from "convex/_generated/api";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Link2Off } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale, useTranslations } from "use-intl";
import { PayHelpLinks, PayResult } from "./PayResult";
import { refusalData } from "@/shared/format/errors";
import { choiceKey, orderPayChoices, PaySheet, type PaySheetChoice } from "./PaySheet";
import { PriceLines } from "./PriceLines";
import { QrWaiting } from "./QrWaiting";
import { StickyPayBar } from "./StickyPayBar";
import { TransferInstructionsView } from "./TransferInstructions";

export type GuestPayServerView = FunctionReturnType<typeof api.pos.guestPay.view>;
export type GuestPayOkView = Extract<GuestPayServerView, { state: "ok" }>;

function newAttemptKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `gp-${crypto.randomUUID()}`;
  }
  return `gp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Private guest pay page (W1b-3): low-information pay-only view for one order.
 *
 * - Reads only over the Convex socket (`api.pos.guestPay.view`), never via URL/loader.
 * - One order, no trip, payer first name only (no email, phone, address, or internal IDs).
 * - Reloading or reopening always shows the same active QR, transfer details, or hosted link,
 *   and never starts a second charge.
 * - Switching methods from an open embedded QR or unsent transfer cancels the prior attempt on
 *   the server first (`cancelOpenAttempt`), never unlocking if money is already captured or in flight.
 */
export function GuestPayPage({ token }: { token: string }) {
  const locale = useLocale();
  const view = useQuery(api.pos.guestPay.view, { token, locale });

  return (
    <div
      data-testid="guest-pay-page"
      data-state={view === undefined ? "loading" : view.state === "unavailable" ? "unavailable" : view.phase}
      className="mx-auto w-full max-w-xl px-4 pb-28 pt-24 sm:px-6 sm:pb-16 sm:pt-28"
    >
      {view === undefined ? (
        <GuestPayLoading />
      ) : view.state === "unavailable" ? (
        <GuestPayUnavailable />
      ) : (
        <GuestPayActive token={token} view={view} />
      )}
    </div>
  );
}

function GuestPayLoading() {
  const t = useTranslations("GuestPay");
  return (
    <div role="status" aria-live="polite" data-testid="guest-pay-loading">
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-3 h-9 w-2/3" />
      <Skeleton className="mt-6 h-48 w-full rounded-2xl" />
      <Skeleton className="mt-4 h-36 w-full rounded-2xl" />
    </div>
  );
}

function GuestPayUnavailable() {
  const t = useTranslations("GuestPay");
  return (
    <section data-testid="guest-pay-unavailable" className="mx-auto max-w-md space-y-6">
      <div className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
        <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-gold/10 text-gold-text">
          <Link2Off aria-hidden="true" className="size-7" />
        </span>
        <h1 className="mt-5 font-serif text-2xl font-semibold text-foreground">{t("unavailableTitle")}</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("unavailableCopy")}</p>
      </div>
      <PayHelpLinks />
    </section>
  );
}

function GuestPayActive({ token, view }: { token: string; view: GuestPayOkView }) {
  const t = useTranslations("GuestPay");
  const pay = useTranslations("Pay");
  const locale = useLocale();
  const startGateway = useAction(api.pos.guestPay.startGateway);
  const startTransfer = useMutation(api.pos.guestPay.startTransfer);
  const markTransferSent = useMutation(api.pos.guestPay.markTransferSent);
  const cancelOpenAttempt = useAction(api.pos.guestPay.cancelOpenAttempt);

  const orderedChoices = useMemo(() => orderPayChoices(view.choices, locale), [view.choices, locale]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState(false);
  const phaseAnnouncement = view.phase === "paid"
    ? t("paidAnnouncement")
    : view.phase === "closed_unpaid"
      ? t("closedAnnouncement")
      : view.phase === "refund_pending"
        ? t("refundPendingAnnouncement")
        : view.phase === "refunded"
          ? t("refundedAnnouncement")
          : view.phase === "needs_help"
            ? t("needsHelpAnnouncement")
            : "";
  // Keeps one stable attempt key per pending click/revision so double-taps replay the exact same attempt.
  const inFlightKey = useRef<{ revision: number; choiceKey: string; attemptKey: string } | null>(null);

  const selectedChoice: PaySheetChoice | null = useMemo(() => {
    if (!orderedChoices.length) return null;
    if (selectedKey) {
      const match = orderedChoices.find((choice) => choiceKey(choice) === selectedKey);
      if (match) return match;
    }
    return orderedChoices[0] ?? null;
  }, [orderedChoices, selectedKey]);

  async function beginChoice(choice: PaySheetChoice) {
    if (busy || switching) return;
    setBusy(true);
    setStartError(null);
    setSwitchError(false);
    const keyForChoice = choiceKey(choice);
    const attemptKey = inFlightKey.current && inFlightKey.current.revision === view.revision && inFlightKey.current.choiceKey === keyForChoice
      ? inFlightKey.current.attemptKey
      : newAttemptKey();
    inFlightKey.current = { revision: view.revision, choiceKey: keyForChoice, attemptKey };

    try {
      if (choice.method === "transfer") {
        await startTransfer({ token, attemptKey, locale });
        inFlightKey.current = null;
      } else {
        const mode = choice.mode === "embedded" ? "embedded" : "hosted";
        const result = await startGateway({ token, attemptKey, method: choice.method, mode, locale });
        inFlightKey.current = null;
        if (result.presentation?.kind === "redirect") {
          window.location.assign(result.presentation.href);
        }
      }
    } catch (error) {
      inFlightKey.current = null;
      setStartError(refusalData(error)?.code === "another_waiting" ? pay("anotherWaiting") : t("startError"));
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitchFromOpen(targetChoice: PaySheetChoice) {
    if (!view.activeAttempt || switching || busy) return;
    setSwitching(true);
    setSwitchError(false);
    setStartError(null);
    try {
      const result = await cancelOpenAttempt({ token, attemptKey: view.activeAttempt.attemptKey });
      if (result.status === "released" || result.status === "already_closed") {
        setSelectedKey(choiceKey(targetChoice));
        setSwitching(false);
        await beginChoice(targetChoice);
        return;
      }
      setSwitchError(true);
    } catch {
      setSwitchError(true);
    } finally {
      setSwitching(false);
    }
  }

  const activeQr = view.phase === "processing"
    && view.activeAttempt?.state === "presented"
    && view.activeAttempt.presentation?.kind === "qr"
    ? view.activeAttempt.presentation
    : null;

  const activeRedirectHref = view.phase === "processing"
    && view.activeAttempt?.state === "presented"
    && view.activeAttempt.presentation?.kind === "redirect"
    ? view.activeAttempt.presentation.href
    : null;

  const fallbackChoices = useMemo(
    () => orderedChoices.filter((choice) => !(choice.method === "promptpay" && choice.mode === "embedded")),
    [orderedChoices],
  );
  const hostedFallbackChoices = useMemo(() => {
    const active = view.activeAttempt;
    if (!active) return [];
    return orderedChoices.filter((choice) => choice.method !== active.method || choice.mode !== active.mode);
  }, [orderedChoices, view.activeAttempt]);
  const cardChoice = orderedChoices.find((choice) => choice.method === "card");
  const showChooser = (
    view.phase === "ready"
    || view.phase === "closed_unpaid"
    || (view.phase === "refunded" && orderedChoices.length > 0)
  ) && view.scope === "bill_pay";
  const showBillSummary = view.lines.length > 0;
  const itemCount = view.lines.reduce((sum, line) => sum + line.qty, 0);

  return (
    <div className="space-y-5">
      <div aria-live="polite" className="sr-only">{phaseAnnouncement}</div>

      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{t("eyebrow")}</p>
        <h1 className="mt-1.5 font-serif text-3xl font-semibold text-foreground sm:text-4xl">{t("heading")}</h1>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {view.payerFirstName ? <span data-testid="guest-pay-first-name">{t("forGuest", { name: view.payerFirstName })}</span> : null}
          {view.payerFirstName ? <span aria-hidden="true">·</span> : null}
          <span className="tabular-nums">{t("billNumber", { number: view.orderNumber })}</span>
        </p>
      </header>

      {showBillSummary ? (
        <section aria-labelledby="bill-summary-heading" className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h2 id="bill-summary-heading" className="mb-3 text-sm font-semibold text-foreground">{t("summaryTitle")}</h2>
          <PriceLines
            lines={view.lines}
            currency={view.currency}
            subtotalMinor={view.subtotalMinor}
            discountMinor={view.discountMinor}
            totalMinor={view.dueMinor}
            vatIncludedNote={view.vatMinor > 0 ? t("vatIncluded") : null}
          />
        </section>
      ) : null}

      {view.phase === "paid" ? (
        <PayResult
          phase="paid"
          amountMinor={view.dueMinor}
          currency={view.currency}
          receiptNumber={view.paid?.receiptNumber ?? null}
        />
      ) : view.phase === "refund_pending" || (view.phase === "refunded" && !showChooser) ? (
        <>
          <PayResult
            phase={view.phase}
            amountMinor={view.refund?.amountMinor ?? view.dueMinor}
            currency={view.refund?.currency ?? view.currency}
          />
          <PayHelpLinks />
        </>
      ) : view.phase === "needs_help" ? (
        <>
          <PayResult
            phase="needs_help"
            amountMinor={view.dueMinor}
            currency={view.currency}
            deskCollecting={view.deskCollecting}
          />
          <PayHelpLinks />
        </>
      ) : view.phase === "waiting_transfer" && view.transferCheck ? (
        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <TransferInstructionsView
            check={view.transferCheck}
            switching={switching}
            onMarkSent={() => markTransferSent({
              token,
              attemptKey: view.activeAttempt?.attemptKey ?? "",
            })}
            onPayByCard={
              view.scope === "bill_pay" && view.transferCheck.state === "reserved" && cardChoice
                ? () => void handleSwitchFromOpen(cardChoice)
                : undefined
            }
          />
          {switchError ? <p role="alert" className="mt-3 text-sm text-destructive">{t("switchError")}</p> : null}
          <PayHelpLinks className="mt-5 border-t border-border pt-5" />
        </section>
      ) : activeQr && view.activeAttempt ? (
        <>
          <QrWaiting
            amountMinor={view.activeAttempt.amountMinor}
            currency={view.activeAttempt.currency}
            qrData={activeQr.data}
            validUntil={view.presentationUntil ?? view.activeAttempt.holdUntil}
            billNumber={view.orderNumber}
            fallbackChoices={view.scope === "bill_pay" ? fallbackChoices : []}
            switching={switching}
            switchError={switchError}
            onSwitchMethod={view.scope === "bill_pay" ? (choice) => void handleSwitchFromOpen(choice) : undefined}
          />
          <PayHelpLinks />
        </>
      ) : view.phase === "processing" ? (
        <>
          <PayResult
            phase="processing"
            amountMinor={view.dueMinor}
            currency={view.currency}
            recoveringPresentation={view.activeAttempt?.recoveringPresentation ?? false}
            redirectHref={activeRedirectHref}
            readOnlyReturn={view.scope === "provider_return"}
            fallbackChoices={view.scope === "bill_pay" && activeRedirectHref ? hostedFallbackChoices : []}
            switching={switching}
            switchError={switchError}
            onSwitchMethod={view.scope === "bill_pay" && activeRedirectHref ? (choice) => void handleSwitchFromOpen(choice) : undefined}
          />
          <PayHelpLinks />
        </>
      ) : (
        <>
          {view.phase === "closed_unpaid" || view.phase === "refunded" ? (
            <PayResult
              phase={view.phase}
              amountMinor={view.phase === "refunded" ? (view.refund?.amountMinor ?? view.dueMinor) : view.dueMinor}
              currency={view.phase === "refunded" ? (view.refund?.currency ?? view.currency) : view.currency}
              closedReason={view.closedReason}
              readOnlyReturn={view.scope === "provider_return"}
            />
          ) : null}

          {showChooser && orderedChoices.length > 0 ? (
            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <PaySheet
                choices={orderedChoices}
                selected={selectedChoice}
                onSelect={(choice) => {
                  setSelectedKey(choiceKey(choice));
                  setStartError(null);
                }}
                locale={locale}
                disabled={busy}
              />
              {startError ? (
                <p role="alert" className="mt-3 text-sm text-destructive">{startError}</p>
              ) : null}
              <StickyPayBar
                itemCount={itemCount}
                amountMinor={view.dueMinor}
                currency={view.currency}
                disabled={!selectedChoice}
                busy={busy}
                onPay={() => {
                  if (selectedChoice) void beginChoice(selectedChoice);
                }}
              />
            </section>
          ) : view.scope === "provider_return" && view.phase === "ready" ? (
            <>
              <section className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground shadow-sm">
                {t("returnReadOnlyNote")}
              </section>
              <PayHelpLinks />
            </>
          ) : view.scope === "bill_pay" ? (
            <>
              <section data-testid="pay-no-methods" className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
                <h2 className="font-serif text-xl font-semibold text-foreground">{t("noMethodsTitle")}</h2>
                <p className="mt-2 text-sm text-muted-foreground">{t("noMethodsCopy")}</p>
              </section>
              <PayHelpLinks />
            </>
          ) : (
            <PayHelpLinks />
          )}
        </>
      )}
    </div>
  );
}
