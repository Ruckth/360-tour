import { PROMPTPAY_MIN_STAY_HOLD_MINUTES } from "convex/shared/siteSettings";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { REMEMBER_ME_DAYS } from "convex/shared/guestPolicy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProgressPlan, type ProgressStep } from "@/components/ui/progress-plan";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/shared/format/errors";
import { formatMoney } from "@/shared/format";

type Settings = FunctionReturnType<typeof api.settings.guestPayments.get>;

const READINESS: Record<Settings["readiness"]["transfer"], string> = {
  needs_account: "Add the bank account to offer bank transfer.",
  off: "Guests are not offered bank transfer.",
  on: "Guests can pay stays by bank transfer. Staff confirm each one under Guest transfers.",
  no_branch: "Guests are not offered bank transfer until the resort’s main branch is set up for the till.",
};

const baht = (minor: number) => formatMoney(minor, "THB", { decimals: "always" });

const PROMPTPAY: Record<Settings["readiness"]["promptpay"], string> = {
  needs_stripe: "Stripe is not set up on this server, so Thai QR cannot be offered.",
  off: "Guests are not offered Thai QR.",
  trial: "Thai QR is in test. Only stays booked with your email see it until you confirm the test below.",
  on: "Guests in Thailand can pay stays by Thai QR on Stripe's page. Stays confirm by themselves.",
};

/** Thai QR's set-up steps. A step ticks only from what the server has saved and proved; only the active one carries detail (how to test is said in full under the steps). */
export function buildPromptPaySteps({ readiness, trialEmail }: {
  readiness: Settings["readiness"];
  trialEmail: string | null;
}): ProgressStep[] {
  const proof = readiness.promptPayProof;
  const stripeReady = readiness.promptpay !== "needs_stripe";
  const holdReady = readiness.newStayHoldMinutes >= PROMPTPAY_MIN_STAY_HOLD_MINUTES;
  // A test that was confirmed once is in test again after a new webhook version: only "on" is confirmed.
  const confirmed = readiness.promptpay === "on";
  const inTest = confirmed || readiness.promptpay === "trial";
  const hasValidProof = Boolean(proof && !proof.staleVersion);

  const s1Done = stripeReady;
  const s2Done = s1Done && holdReady;
  const s3Done = s2Done && inTest;
  const s4Done = s3Done && (hasValidProof || confirmed);
  const s5Done = s4Done;
  const s6Done = s5Done && confirmed;

  const statusOf = (done: boolean, prevDone: boolean): ProgressStep["status"] =>
    done ? "done" : prevDone ? "running" : "pending";

  const s1 = statusOf(s1Done, true);
  const s2 = statusOf(s2Done, s1Done);
  const s3 = statusOf(s3Done, s2Done);
  const s4 = statusOf(s4Done, s3Done);
  const s5 = statusOf(s5Done, s4Done);
  const s6 = statusOf(s6Done, s5Done);

  return [
    {
      id: "stripe",
      title: "Stripe ready",
      status: s1,
      detail: s1 === "running" && readiness.testMode !== "refused" ? PROMPTPAY.needs_stripe : undefined,
    },
    {
      id: "hold",
      title: `Hold ${PROMPTPAY_MIN_STAY_HOLD_MINUTES} min`,
      status: s2,
      detail:
        s2 === "running"
          ? `New bookings hold dates for ${readiness.newStayHoldMinutes} min. Set unpaid hold to ${PROMPTPAY_MIN_STAY_HOLD_MINUTES}+ min in Booking rules.`
          : undefined,
    },
    {
      id: "test",
      title: "On for your own email",
      status: s3,
      detail: s3 === "running" ? `Switch Thai QR on above and save. Only stays booked with ${trialEmail ?? "your staff email"} see it.` : undefined,
    },
    {
      id: "pay",
      title: "Pay with browser closed",
      status: s4,
    },
    {
      id: "refund",
      title: "Refund in Stripe",
      status: s5,
    },
    {
      id: "confirm",
      title: "Confirm",
      status: s6,
      detail: s6 === "running" ? "Tick the box below and save to offer Thai QR to all guests." : undefined,
    },
  ];
}

const CARD: Record<Settings["readiness"]["card"], string> = {
  needs_stripe: "Stripe is not set up on this server, so card cannot be offered.",
  off: "Guests are not offered card.",
  trial: "Card is in test. Only stays booked with your email see it until you confirm the test below.",
  on: "Guests can pay by card on Stripe's page. Stays confirm by themselves.",
};

const TEST_MODE: Record<NonNullable<Settings["readiness"]["testMode"]>, string> = {
  refused: "Test mode. Stripe is connected with a test key, so guests on the live site cannot pay by card or Thai QR. Connect the live Stripe account to offer them.",
  works_here: "Test mode. Stripe is connected with a test key: payments here move no real money.",
};

/** What the owner can change here. The bank account is one thing: its four lines are only ever saved together. */
function fieldsOf(settings: Settings) {
  const account = settings.transferAccount;
  return {
    bankName: account?.bankName ?? "", accountName: account?.accountName ?? "", accountNumber: account?.accountNumber ?? "", promptPayId: account?.promptPayId ?? "",
    hours: String(settings.transferCheckHours), transfer: settings.stayGuestTransfer, remember: settings.rememberGuestDetails, promptPay: settings.stripeHostedPromptPay, card: settings.stripeHostedCard,
  };
}
type Fields = ReturnType<typeof fieldsOf>;
const ACCOUNT = ["bankName", "accountName", "accountNumber", "promptPayId"] as const;
const pick = (fields: Fields, keys: readonly (keyof Fields)[]) => Object.fromEntries(keys.map((key) => [key, fields[key]])) as Partial<Fields>;

/**
 * W1a owner settings for how guests pay (Settings › Guest payments, owners only). Every new way to pay is off
 * until saved on; turning one off stops new attempts, and transfers already sent still get checked.
 *
 * Paying a bill online (guestOrderPay, guestPayPages, stripeEmbeddedPromptPay) has no switches here: nothing
 * sends a guest a bill's pay link yet, so they did nothing. The server keeps what is stored and still finishes
 * a started payment; the switches come back with the desk's button that sends the link.
 */
export function GuestPaymentsSettings() {
  const settings = useQuery(api.settings.guestPayments.get, {});
  if (settings === undefined) return <div className="flex justify-center p-6"><Spinner /></div>;
  return <GuestPaymentsForm settings={settings} />;
}

function GuestPaymentsForm({ settings }: { settings: Settings }) {
  const update = useMutation(api.settings.guestPayments.update);
  const saved = fieldsOf(settings);
  // Only what was changed here, over what is saved now; `begun`: what was saved when that change began.
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const [begun, setBegun] = useState<Partial<Fields>>({});
  const { bankName, accountName, accountNumber, promptPayId, hours, transfer, remember, promptPay, card } = { ...saved, ...draft };
  const changed = (key: keyof Fields) => key in draft && draft[key] !== saved[key];
  // Saved by someone else while it was being changed here: nobody's value is saved over unseen.
  const clash = (Object.keys(draft) as (keyof Fields)[]).filter((key) => changed(key) && begun[key] !== saved[key]);
  const accountClash = ACCOUNT.some((key) => clash.includes(key));

  function edit(change: Partial<Fields>) {
    const keys = Object.keys(change) as (keyof Fields)[];
    const whole = keys.some((key) => (ACCOUNT as readonly string[]).includes(key)) ? [...keys, ...ACCOUNT] : keys;
    const fresh = whole.filter((key) => !(key in draft));
    setBegun({ ...begun, ...pick(saved, fresh) });
    setDraft({ ...pick(saved, fresh), ...draft, ...change });
    setMessage(null);
  }
  function takeSaved() {
    const dropped = new Set<string>(accountClash ? [...clash, ...ACCOUNT] : clash);
    setDraft(Object.fromEntries(Object.entries(draft).filter(([key]) => !dropped.has(key))));
  }
  const [confirmProof, setConfirmProof] = useState(false);
  const [confirmCard, setConfirmCard] = useState(false);
  const cardProof = settings.readiness.cardProof;
  const proof = settings.readiness.promptPayProof;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const hasAccount = Boolean(bankName.trim() || accountName.trim() || accountNumber.trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    if (clash.length) return;
    setBusy(true);
    setMessage(null);
    try {
      await update({
        expectedRevision: settings.revision,
        ...(changed("transfer") ? { stayGuestTransfer: transfer } : {}),
        ...(changed("remember") ? { rememberGuestDetails: remember } : {}),
        ...(ACCOUNT.some(changed) ? { transferAccount: hasAccount ? { bankName, accountName, accountNumber, ...(promptPayId.trim() ? { promptPayId } : {}) } : null } : {}),
        ...(changed("hours") ? { transferCheckHours: Number(hours) } : {}),
        ...(changed("promptPay") ? { stripeHostedPromptPay: promptPay } : {}),
        ...(changed("card") ? { stripeHostedCard: card } : {}),
        ...(confirmCard ? { confirmCardProof: true as const } : {}),
        ...(confirmProof ? { confirmPromptPayProof: true as const } : {}),
      });
      setDraft({});
      setConfirmProof(false);
      setConfirmCard(false);
      setMessage("Saved.");
    } catch (error) {
      setMessage(errorText(error, "Could not save payment settings."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="max-w-2xl space-y-6">
      {settings.readiness.testMode && (
        <Alert variant="warning" data-testid="stripe-test-mode"><AlertDescription>{TEST_MODE[settings.readiness.testMode]}</AlertDescription></Alert>
      )}
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Card through Stripe</h2>
        {settings.readiness.testMode !== "refused" && <Alert><AlertDescription>{CARD[settings.readiness.card]}</AlertDescription></Alert>}
        <label className="flex min-h-11 items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer card to guests</span>
          <Switch checked={card} onCheckedChange={card => edit({ card })} disabled={settings.readiness.card === "needs_stripe" && !card} aria-label="Offer card to guests" />
        </label>
        <p className="text-sm text-muted-foreground">For stays and services with a deposit. The card terminal at the desk is not affected.</p>
        {settings.readiness.card === "trial" && (
          <p className="text-sm" data-testid="card-trial">
            To test it, book a stay on the website with {settings.stripeCardTrialEmail ?? "your staff email"} and pay it by card. Check the stay shows paid, then refund the whole payment in Stripe.
            When the refund arrives, confirm it here.
          </p>
        )}
        {cardProof && (
          <p className="break-words text-sm text-muted-foreground" data-testid="card-proof">Test payment {cardProof.paymentIntentId} of {baht(cardProof.amountMinor)}, refunded in full.</p>
        )}
        {settings.readiness.card === "trial" && cardProof && !cardProof.confirmedAt && (
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmCard} onChange={e => setConfirmCard(e.target.checked)} />
            <span>I paid {cardProof.paymentIntentId} by card, the stay confirmed by itself and the refund came back. Offer card to all guests.</span>
          </label>
        )}
        {settings.readiness.card !== "needs_stripe" && (
          <p className="text-xs text-muted-foreground">A new Stripe secret key, even on the same account, needs a new test payment before guests see card again.</p>
        )}
      </section>
      <section className="space-y-3 border-t border-border pt-6">
        <h2 className="text-base font-semibold">Bank transfer for stays</h2>
        <Alert><AlertDescription>{READINESS[settings.readiness.transfer]}</AlertDescription></Alert>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="gp-bank">Bank</Label>
            <Input id="gp-bank" value={bankName} onChange={e => edit({ bankName: e.target.value })} maxLength={80} /></div>
          <div className="space-y-1"><Label htmlFor="gp-name">Account name</Label>
            <Input id="gp-name" value={accountName} onChange={e => edit({ accountName: e.target.value })} maxLength={120} /></div>
          <div className="space-y-1"><Label htmlFor="gp-number">Account number</Label>
            <Input id="gp-number" value={accountNumber} onChange={e => edit({ accountNumber: e.target.value })} inputMode="numeric" maxLength={30} /></div>
          <div className="space-y-1"><Label htmlFor="gp-promptpay">PromptPay company tax ID (optional)</Label>
            <Input id="gp-promptpay" value={promptPayId} onChange={e => edit({ promptPayId: e.target.value })} inputMode="numeric" maxLength={17} /></div>
          <div className="space-y-1"><Label htmlFor="gp-hours">Hours to check a sent transfer</Label>
            <Input id="gp-hours" aria-describedby="gp-hours-hint" type="number" min={1} max={24} step={1} value={hours} onChange={e => edit({ hours: e.target.value })} />
            <p id="gp-hours-hint" className="text-xs text-muted-foreground">Then staff are told again. The dates stay kept until someone answers.</p></div>
        </div>
        <p className="text-sm text-muted-foreground">
          Guests see these details and a PromptPay QR with the exact amount. Staff confirm each transfer in the till, which issues the receipt.
          The PromptPay tax ID must pay into this same account, because staff look for the money on its statement.
          Keep this off until your accountant approves that receipt for transfers.
        </p>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer bank transfer to guests</span>
          <Switch checked={transfer} onCheckedChange={transfer => edit({ transfer })} aria-label="Offer bank transfer to guests" />
        </label>
      </section>
      <section className="space-y-3 border-t border-border pt-6">
        <h2 className="text-base font-semibold">Thai QR (PromptPay) through Stripe</h2>
        {settings.readiness.testMode !== "refused" && <p className="text-sm text-muted-foreground">{PROMPTPAY[settings.readiness.promptpay]}</p>}
        <label className="flex min-h-11 items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer Thai QR through Stripe</span>
          <Switch checked={promptPay} onCheckedChange={promptPay => edit({ promptPay })} disabled={settings.readiness.promptpay === "needs_stripe" && !promptPay} aria-label="Offer Thai QR through Stripe" />
        </label>
        <p className="text-sm text-muted-foreground">
          Needs a Stripe account registered in Thailand with PromptPay turned on. Guests pay ฿10 to ฿999,999.99 from a Thai banking app.
          Refunds wait until Stripe emails the guest for the bank account they paid from.
        </p>
        <ProgressPlan
          title="Thai QR set-up"
          steps={buildPromptPaySteps({
            readiness: settings.readiness,
            trialEmail: settings.stripePromptPayTrialEmail,
          })}
        />
        {promptPay && settings.readiness.newStayHoldMinutes < PROMPTPAY_MIN_STAY_HOLD_MINUTES && (
          <Alert variant="warning"><AlertDescription>
            New bookings hold their dates for {settings.readiness.newStayHoldMinutes} minutes. Thai QR needs at least 32 of them left when the guest opens it,
            so set the unpaid booking hold to 60 minutes or more under Booking rules. Card and bank transfer are not affected.
          </AlertDescription></Alert>
        )}
        {settings.readiness.promptpay === "trial" && (
          <p className="text-sm" data-testid="promptpay-trial">
            To test it, book a stay on the website with {settings.stripePromptPayTrialEmail ?? "your staff email"}. Pay it by Thai QR in a real banking app and
            close the browser before Stripe sends you back. Check the stay shows paid, then refund the whole payment in Stripe. When the refund arrives, confirm it here.
          </p>
        )}
        {proof && (
          <p className="text-sm text-muted-foreground" data-testid="promptpay-proof">
            Test payment {proof.paymentIntentId}{proof.amountMinor !== null ? ` of ${baht(proof.amountMinor)}` : ""}, refunded in full. Its Stripe webhook events came with API version {proof.apiVersion}.
          </p>
        )}
        {proof?.staleVersion && (
          <Alert variant="warning"><AlertDescription>
            Stripe now sends webhooks for this site with API version {proof.staleVersion}, not {proof.apiVersion} as on the test payment, so Thai QR is back in test.
            Repeat the test payment and refund to offer it again. Stripe payments with the new version wait for staff under Stripe payments and refunds.
          </AlertDescription></Alert>
        )}
        {settings.readiness.promptpay === "trial" && proof && !proof.staleVersion && !proof.confirmedAt && (
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmProof} onChange={e => setConfirmProof(e.target.checked)} />
            <span>I paid {proof.paymentIntentId} in a real banking app with the browser closed, the stay confirmed by itself and the refund reached my bank account. Offer Thai QR to all guests.</span>
          </label>
        )}
        {settings.readiness.promptpay !== "needs_stripe" && (
          <p className="text-xs text-muted-foreground">A new Stripe secret key, even on the same account, needs a new test payment before guests see Thai QR again.</p>
        )}
      </section>
      <section className="space-y-2 border-t border-border pt-6">
        <h2 className="text-base font-semibold">Remember guest details</h2>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm">Let guests choose to keep their name, email and phone on their device for {REMEMBER_ME_DAYS} days. Never card or link details. Turning this off removes them from a device the next time it opens the booking form or privacy page.</span>
          <Switch checked={remember} onCheckedChange={remember => edit({ remember })} aria-label="Let guests remember their details" />
        </label>
      </section>
      {clash.length > 0 && (
        <Alert variant="warning" data-testid="gp-conflict"><AlertDescription className="space-y-3">
          <p>
            {accountClash ? <>The saved bank account changed while you were typing. It is now: {ACCOUNT.map((key) => saved[key]).filter(Boolean).join(", ") || "none"}.</>
              : clash.includes("hours") ? <>The hours to check a transfer changed while you were typing. Saved now: {saved.hours}.</>
                : "What you are changing was just changed by someone else."} Yours is not saved.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" className="min-h-11 underline underline-offset-4" onClick={takeSaved}>Use the saved one</Button>
            <Button type="button" variant="ghost" className="min-h-11 underline underline-offset-4" onClick={() => setBegun({ ...begun, ...pick(saved, clash) })}>Keep what I typed</Button>
          </div>
        </AlertDescription></Alert>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy || clash.length > 0}>Save</Button>
        {message && <p role="status" className="text-sm">{message}</p>}
      </div>
    </form>
  );
}
