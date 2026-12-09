"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import {
  SMS_CONSENT_SOURCES,
  SMS_CONSENT_SOURCE_LABELS,
  SMS_CONSENT_WORDING_V1,
  SMS_RECOMMENDED_MAX_SEGMENTS,
  analyzeSmsSegments,
  checkSmsUrlPolicy,
  normalizeSmsDestination,
  oneWaySmsPolicyError,
  type SmsConsentRecordSource,
} from "convex/shared/sms";
import { AlertTriangle, ShieldAlert, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { AdminSession } from "@/components/admin/admin-chat-types";
import { TONES } from "@/components/admin/status-tones";
import { cn } from "@/lib/utils";
import { errorText } from "@/lib/staff-bookings";

export function useSmsComposerGuard(session: AdminSession | null, draft: string) {
  const isSms = session?.channel === "sms";
  const config = useQuery(api.messaging.smsPilot.getPilotConfig, isSms ? {} : "skip");
  if (!isSms || !session) {
    return {
      isSms: false as const,
      sendBlocked: false,
      blockReason: null as string | null,
      config: undefined,
    };
  }

  const destination = normalizeSmsDestination(session.visitorPhone);
  const consent = session.smsConsent;
  const sender = session.staffChannelAddress;
  const senderFromConfig = config?.senders.find((item) => item.address === sender);
  // Two-way is explicit allowlist only; default to one-way until verified in config.
  const isTwoWay = senderFromConfig?.capability === "two_way";
  const consentValid = Boolean(
    destination
    && sender
    && consent
    && consent.status === "opted_in"
    && consent.phoneE164 === destination
    && consent.accountAddress === sender,
  );
  const urlPolicy = draft.trim()
    ? checkSmsUrlPolicy(draft.trim(), {
        destinationE164: destination,
        allowedDomains: config?.allowedUrlDomains,
      })
    : { ok: true as const, urls: [] };
  const oneWayError = !isTwoWay && config
    ? oneWaySmsPolicyError(draft.trim() ? draft : undefined, config.helpContact)
    : null;

  let blockReason: string | null = null;
  if (config && !config.replyEnabled) {
    blockReason = "SMS replies are turned off for this deployment.";
  } else if (config && !config.credentialsConfigured) {
    blockReason = "Twilio SMS credentials are not configured in Convex.";
  } else if (!destination) {
    blockReason = "This SMS conversation has no valid E.164 phone number.";
  } else if (!sender) {
    blockReason = "This SMS conversation has no configured resort sender.";
  } else if (consent?.status === "opted_out") {
    blockReason = "Guest opted out of SMS messages. Sending is blocked.";
  } else if (!consentValid) {
    blockReason = `SMS consent is not recorded for ${destination}. Record permission before sending.`;
  } else if (oneWayError) {
    blockReason = oneWayError;
  } else if (!urlPolicy.ok) {
    blockReason = urlPolicy.reason;
  }

  return {
    isSms: true as const,
    sendBlocked: Boolean(blockReason),
    blockReason,
    config,
  };
}

export function SmsComposerBar({
  session,
  draft,
  onDraftChange,
  config,
}: {
  session: AdminSession;
  draft: string;
  onDraftChange: (value: string) => void;
  config?: {
    replyEnabled: boolean;
    inboundEnabled: boolean;
    credentialsConfigured: boolean;
    senders: Array<{ address: string; capability: "two_way" | "one_way" }>;
    defaultSender: string | null;
    allowedUrlDomains: string[];
    helpContact: string | null;
    wording: { version: string; text: string };
  };
}) {
  const recordConsent = useMutation(api.messaging.smsPilot.recordSmsConsent);
  const [showConsentForm, setShowConsentForm] = useState(false);
  const [source, setSource] = useState<SmsConsentRecordSource>("guest_message");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const checkboxId = useId();
  const sourceId = useId();

  const destination = normalizeSmsDestination(session.visitorPhone);
  const sender = session.staffChannelAddress;
  const senderFromConfig = config?.senders.find((item) => item.address === sender);
  // Two-way is explicit allowlist only; default to one-way until verified in config.
  const senderCapability: "two_way" | "one_way" = senderFromConfig?.capability === "two_way" ? "two_way" : "one_way";
  const oneWayError = senderCapability === "one_way" && config
    ? oneWaySmsPolicyError(draft.trim() ? draft : undefined, config.helpContact)
    : null;
  const optOutSnippet = config?.helpContact ? `To opt out of SMS, contact ${config.helpContact}.` : null;

  const consent = session.smsConsent;
  const consentMatches = Boolean(
    destination
    && sender
    && consent
    && consent.status === "opted_in"
    && consent.phoneE164 === destination
    && consent.accountAddress === sender,
  );
  const optedOut = consent?.status === "opted_out" && consent.phoneE164 === destination;

  const segments = analyzeSmsSegments(draft);
  const urlPolicy = draft.trim()
    ? checkSmsUrlPolicy(draft.trim(), {
        destinationE164: destination,
        allowedDomains: config?.allowedUrlDomains,
      })
    : { ok: true as const, urls: [] };

  async function handleOptOut() {
    if (!destination || !sender) return;
    setBusy(true);
    setActionError(null);
    try {
      await recordConsent({
        phone: destination,
        accountAddress: sender,
        status: "opted_out",
        source: "staff_opt_out",
        sessionId: session._id,
      });
    } catch (err) {
      setActionError(errorText(err, "Could not record opt-out."));
    } finally {
      setBusy(false);
    }
  }

  async function handleGrantConsent() {
    if (!destination || !sender || !confirmed) return;
    setBusy(true);
    setActionError(null);
    try {
      await recordConsent({
        phone: destination,
        accountAddress: sender,
        status: "opted_in",
        source,
        wordingVersion: SMS_CONSENT_WORDING_V1.version,
        ...(session.visitorName ? { guestName: session.visitorName } : {}),
        sessionId: session._id,
      });
      setShowConsentForm(false);
      setConfirmed(false);
    } catch (err) {
      setActionError(errorText(err, "Could not record SMS consent."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-2.5 space-y-2 text-xs" data-testid="sms-composer-bar">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            tone={consentMatches ? "success" : optedOut ? "danger" : "warning"}
            label={consentMatches ? "SMS consented" : optedOut ? "SMS opted out" : "Consent required"}
          />
          <span className="text-muted-foreground">
            From <span className="font-mono text-foreground">{sender ?? "unconfigured"}</span> ·{" "}
            {senderCapability === "two_way" ? "Two-way verified number" : "One-way route"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {consentMatches ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => void handleOptOut()}
            >
              Record opt-out
            </Button>
          ) : destination && sender ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => setShowConsentForm((prev) => !prev)}
            >
              {showConsentForm ? "Cancel" : "Record SMS consent"}
            </Button>
          ) : null}
        </div>
      </div>

      {senderCapability === "one_way" ? (
        <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
          <p className="min-w-0 flex-1">
            One-way sender: guests cannot reply by SMS.
            {config?.helpContact
              ? ` Include ${config.helpContact} in the message so the guest has a visible opt-out route.`
              : " Configure SMS_HELP_CONTACT before sending on one-way routes."}
          </p>
          {optOutSnippet && !draft.toLowerCase().includes(config!.helpContact!.toLowerCase()) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 px-2 text-xs"
              onClick={() => onDraftChange(draft.trim() ? `${draft.trim()} ${optOutSnippet}` : optOutSnippet)}
            >
              Insert opt-out route
            </Button>
          ) : null}
        </div>
      ) : null}

      {oneWayError && draft.trim() ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive">
          {oneWayError}
        </p>
      ) : null}

      {optedOut ? (
        <p role="alert" className="flex items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          Guest opted out of SMS for {destination}. Outbound sending is blocked.
        </p>
      ) : !consentMatches ? (
        <p role="alert" className={cn("flex items-center gap-1.5 rounded-md border px-2.5 py-1.5", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          SMS consent is not recorded for {destination ?? "this number"} on {sender ?? "this route"}. Record permission before sending.
        </p>
      ) : null}

      {showConsentForm && destination && sender ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <p className="font-medium text-foreground">
            Record SMS consent for <span className="font-mono">{destination}</span> on <span className="font-mono">{sender}</span>
          </p>
          <p className="text-muted-foreground">{SMS_CONSENT_WORDING_V1.text}</p>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={sourceId} className="text-muted-foreground">Source:</label>
            <div className="w-48">
              <SelectField
                id={sourceId}
                value={source}
                onValueChange={(value) => setSource(value as SmsConsentRecordSource)}
                options={SMS_CONSENT_SOURCES.map((item) => ({ value: item, label: SMS_CONSENT_SOURCE_LABELS[item] }))}
                className="h-8 text-xs"
              />
            </div>
          </div>
          <label htmlFor={checkboxId} className="flex items-start gap-2 text-foreground">
            <input
              id={checkboxId}
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-0.5 size-4 rounded border-input"
            />
            <span>Guest explicitly agreed to SMS follow-ups for this exact E.164 number.</span>
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!confirmed || busy}
            onClick={() => void handleGrantConsent()}
            className="gap-1.5"
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            Save consent
          </Button>
        </div>
      ) : null}

      {!urlPolicy.ok ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive">
          {urlPolicy.reason}
        </p>
      ) : null}

      {actionError ? (
        <p role="alert" className="text-destructive">{actionError}</p>
      ) : null}

      <div
        data-testid="sms-segment-counter"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground"
      >
        <span>
          <strong className="font-medium text-foreground">{segments.encoding}</strong> ·{" "}
          {segments.units} {segments.encoding === "GSM-7" ? "septets" : "UTF-16 units"} ·{" "}
          <strong className={cn("font-medium", segments.segments > SMS_RECOMMENDED_MAX_SEGMENTS ? TONES.warning.text : "text-foreground")}>
            {segments.segments} {segments.segments === 1 ? "segment" : "segments"}
          </strong>
          {segments.segments > 0 ? ` (${segments.remaining} left in ${segments.perSegment}-unit part)` : " (160 GSM-7 / 70 Thai UCS-2)"}
        </span>
        {segments.encoding === "UCS-2" ? (
          <span className="text-[11px]">
            UCS-2 active{segments.nonGsmChars.length ? ` (${segments.nonGsmChars.join(" ")})` : ""} · 70 single / 67 multi
          </span>
        ) : null}
      </div>
    </div>
  );
}
