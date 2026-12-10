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
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/lib/staff-bookings";
import { formatMoney } from "@/shared/format";

type Settings = FunctionReturnType<typeof api.settings.guestPayments.get>;

const READINESS: Record<Settings["readiness"]["transfer"], string> = {
  needs_account: "Add the bank account to offer bank transfer.",
  off: "Guests are not offered bank transfer.",
  on: "Guests can pay stays by bank transfer. Staff confirm each one under Guest transfers.",
  till_mode: "Guests are not offered bank transfer while this till takes payments through the new payments panel, which cannot confirm transfers yet.",
  no_branch: "Guests are not offered bank transfer until the resort’s main branch is set up for the till.",
};

const baht = (minor: number) => formatMoney(minor, "THB", { decimals: "always" });

const PROMPTPAY: Record<Settings["readiness"]["promptpay"], string> = {
  needs_stripe: "Stripe is not set up on this server, so Thai QR cannot be offered.",
  off: "Guests are not offered Thai QR.",
  trial: "Thai QR is in test. Only stays booked with your email see it until you confirm the test below.",
  on: "Guests in Thailand can pay stays by Thai QR on Stripe's page. Stays confirm by themselves.",
};

const EMBEDDED: Record<Settings["readiness"]["embeddedPromptpay"], string> = {
  needs_stripe: "Stripe is not set up on this server, so bills cannot offer our own Thai QR screen.",
  off: "Bills paid online are not offered our own Thai QR screen.",
  trial: "Our own Thai QR screen is in test. Only bills for the customer with the trial email see it until you confirm a test payment below.",
  on: "Bills paid online offer our own Thai QR screen. Bills close by themselves once paid.",
};

/**
 * W1a owner settings for how guests pay (Settings › Guest payments, owners only). Every new way to pay is off
 * until saved on; turning one off stops new attempts, and transfers already sent still get checked.
 */
export function GuestPaymentsSettings() {
  const settings = useQuery(api.settings.guestPayments.get, {});
  if (settings === undefined) return <div className="flex justify-center p-6"><Spinner /></div>;
  return <GuestPaymentsForm key={settings.revision} settings={settings} />;
}

function GuestPaymentsForm({ settings }: { settings: Settings }) {
  const update = useMutation(api.settings.guestPayments.update);
  const account = settings.transferAccount;
  const [bankName, setBankName] = useState(account?.bankName ?? "");
  const [accountName, setAccountName] = useState(account?.accountName ?? "");
  const [accountNumber, setAccountNumber] = useState(account?.accountNumber ?? "");
  const [promptPayId, setPromptPayId] = useState(account?.promptPayId ?? "");
  const [hours, setHours] = useState(String(settings.transferCheckHours));
  const [transfer, setTransfer] = useState(settings.stayGuestTransfer);
  const [remember, setRemember] = useState(settings.rememberGuestDetails);
  const [promptPay, setPromptPay] = useState(settings.stripeHostedPromptPay);
  const [orderPay, setOrderPay] = useState(settings.guestOrderPay);
  const [payPages, setPayPages] = useState(settings.guestPayPages);
  const [embedded, setEmbedded] = useState(settings.stripeEmbeddedPromptPay);
  const [confirmProof, setConfirmProof] = useState(false);
  const proof = settings.readiness.promptPayProof;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const hasAccount = Boolean(bankName.trim() || accountName.trim() || accountNumber.trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await update({
        expectedRevision: settings.revision,
        stayGuestTransfer: transfer,
        rememberGuestDetails: remember,
        transferAccount: hasAccount ? { bankName, accountName, accountNumber, ...(promptPayId.trim() ? { promptPayId } : {}) } : null,
        transferCheckHours: Number(hours),
        stripeHostedPromptPay: promptPay,
        guestOrderPay: orderPay,
        guestPayPages: payPages,
        stripeEmbeddedPromptPay: embedded,
        ...(confirmProof ? { confirmPromptPayProof: true as const } : {}),
      });
      setMessage("Saved.");
    } catch (error) {
      setMessage(errorText(error, "Could not save payment settings."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="max-w-2xl space-y-6">
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Bank transfer for stays</h2>
        <Alert><AlertDescription>{READINESS[settings.readiness.transfer]}{settings.readiness.card ? " Card checkout stays on." : " Card checkout is not configured on this server."}</AlertDescription></Alert>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="gp-bank">Bank</Label>
            <Input id="gp-bank" value={bankName} onChange={e => setBankName(e.target.value)} maxLength={80} /></div>
          <div className="space-y-1"><Label htmlFor="gp-name">Account name</Label>
            <Input id="gp-name" value={accountName} onChange={e => setAccountName(e.target.value)} maxLength={120} /></div>
          <div className="space-y-1"><Label htmlFor="gp-number">Account number</Label>
            <Input id="gp-number" value={accountNumber} onChange={e => setAccountNumber(e.target.value)} inputMode="numeric" maxLength={30} /></div>
          <div className="space-y-1"><Label htmlFor="gp-promptpay">PromptPay company tax ID (optional)</Label>
            <Input id="gp-promptpay" value={promptPayId} onChange={e => setPromptPayId(e.target.value)} inputMode="numeric" maxLength={17} /></div>
          <div className="space-y-1"><Label htmlFor="gp-hours">Hours staff have to check a sent transfer</Label>
            <Input id="gp-hours" type="number" min={1} max={24} step={1} value={hours} onChange={e => setHours(e.target.value)} /></div>
        </div>
        <p className="text-sm text-muted-foreground">
          Guests see these details and a PromptPay QR with the exact amount. Staff confirm each transfer in the till, which issues the receipt.
          The PromptPay tax ID must pay into this same account, because staff look for the money on its statement.
          Keep this off until your accountant approves that receipt for transfers.
        </p>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer bank transfer to guests</span>
          <Switch checked={transfer} onCheckedChange={setTransfer} aria-label="Offer bank transfer to guests" />
        </label>
      </section>
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Thai QR (PromptPay) through Stripe</h2>
        <Alert><AlertDescription>{PROMPTPAY[settings.readiness.promptpay]}</AlertDescription></Alert>
        <p className="text-sm text-muted-foreground">
          Needs a Stripe account registered in Thailand with PromptPay turned on. Guests pay ฿10 to ฿999,999.99 from a Thai banking app.
          Refunds wait until Stripe emails the guest for the bank account they paid from.
        </p>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer Thai QR through Stripe</span>
          <Switch checked={promptPay} onCheckedChange={setPromptPay} disabled={settings.readiness.promptpay === "needs_stripe" && !promptPay} aria-label="Offer Thai QR through Stripe" />
        </label>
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
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmProof} onChange={e => setConfirmProof(e.target.checked)} />
            <span>I paid {proof.paymentIntentId} in a real banking app with the browser closed, the stay confirmed by itself and the refund reached my bank account. Offer Thai QR to all guests.</span>
          </label>
        )}
        {settings.readiness.promptpay !== "needs_stripe" && (
          <p className="text-xs text-muted-foreground">A new Stripe secret key, even on the same account, needs a new test payment before guests see Thai QR again.</p>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Online bill payments</h2>
        <label className="flex items-center justify-between gap-4">
          <span className="grid gap-1">
            <span className="text-sm font-medium">Let guests pay bills online</span>
            <span id="gp-order-pay-hint" className="text-xs text-muted-foreground">Turning this off stops new online bill payments only. Payments already started still finish.</span>
          </span>
          <Switch checked={orderPay} onCheckedChange={setOrderPay} aria-label="Let guests pay bills online" aria-describedby="gp-order-pay-hint" />
        </label>
        <label className="flex items-center justify-between gap-4">
          <span className="grid gap-1">
            <span className="text-sm font-medium">Private pay pages for bills</span>
            <span id="gp-pay-pages-hint" className="text-xs text-muted-foreground">
              Keep this off until pay-link tokens are hidden from the web host&apos;s logs. Nothing sends pay links yet: they start with the desk&apos;s Send pay link.
              Turning this off stops new pay links and payments; links already sent still show the bill&apos;s status.
            </span>
          </span>
          <Switch checked={payPages} onCheckedChange={setPayPages} aria-label="Private pay pages for bills" aria-describedby="gp-pay-pages-hint" />
        </label>
      </section>
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Our own Thai QR screen for bills</h2>
        <Alert><AlertDescription>{EMBEDDED[settings.readiness.embeddedPromptpay]}</AlertDescription></Alert>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Offer our own Thai QR screen on bills</span>
          <Switch checked={embedded} onCheckedChange={setEmbedded} disabled={settings.readiness.embeddedPromptpay === "needs_stripe" && !embedded} aria-label="Offer our own Thai QR screen on bills" />
        </label>
        {settings.readiness.embeddedPromptpay === "trial" && <EmbeddedProof trialEmail={settings.stripeEmbeddedPromptPayTrialEmail} />}
        {settings.stripeEmbeddedPromptPayProof && settings.readiness.embeddedPromptpay === "on" && (
          <p className="text-sm text-muted-foreground" data-testid="embedded-proof">
            Confirmed with test payment {settings.stripeEmbeddedPromptPayProof.paymentIntentId} of {baht(settings.stripeEmbeddedPromptPayProof.amountMinor)}.
          </p>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Remember guest details</h2>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm">Let guests choose to keep their name, email and phone on their device for {REMEMBER_ME_DAYS} days. Never card or link details. Turning this off removes them from a device the next time it opens the booking form or privacy page.</span>
          <Switch checked={remember} onCheckedChange={setRemember} aria-label="Let guests remember their details" />
        </label>
      </section>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>Save</Button>
        {message && <p role="status" className="text-sm">{message}</p>}
      </div>
    </form>
  );
}

/** The owner enters the Stripe payment id of their own test bill paid with our Thai QR screen; the server checks it. */
function EmbeddedProof({ trialEmail }: { trialEmail: string | null }) {
  const confirm = useMutation(api.pos.onlinePayments.confirmEmbeddedPromptPayProof);
  const [paymentIntentId, setPaymentIntentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await confirm({ paymentIntentId: paymentIntentId.trim() });
    } catch (caught) {
      setError(errorText(caught, "Could not confirm the test payment."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2" data-testid="embedded-trial">
      <p className="text-sm">
        To test it, pay a bill for a customer with {trialEmail ?? "your staff email"} using our Thai QR screen in a real banking app, then refund it in Stripe.
        Enter its Stripe payment id (it starts with pi_) to offer the screen to all guests.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1"><Label htmlFor="gp-embedded-proof">Stripe payment id</Label>
          <Input id="gp-embedded-proof" value={paymentIntentId} onChange={e => setPaymentIntentId(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (paymentIntentId.trim() && !busy) void submit(); } }} placeholder="pi_…" maxLength={100} autoComplete="off" disabled={busy} /></div>
        <Button type="button" variant="outline" disabled={busy || !paymentIntentId.trim()} onClick={() => void submit()}>{busy ? "Confirming…" : "Confirm test payment"}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
