import { TechnicalDetails } from "@/components/admin/TechnicalDetails";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import {
  SMS_CONSENT_SOURCES,
  SMS_CONSENT_SOURCE_LABELS,
  SMS_CONSENT_WORDING_V1,
  normalizeSmsDestination,
  type SmsConsentRecordSource,
  type SmsConsentStoredSource,
} from "convex/shared/sms";
import { Plus, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { formatDateTime } from "@/components/admin/admin-chat-format";
import { TONES } from "@/components/admin/status-tones";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";

type SmsDialogTab = "contacts" | "record";
type ConsentStatusFilter = "opted_in" | "opted_out" | "all";

function sourceDisplayLabel(source: string) {
  return SMS_CONSENT_SOURCE_LABELS[source as SmsConsentStoredSource] ?? source;
}

/** No trigger of its own: the Chats ⋯ menu opens it and takes focus back on close. */
export function SmsFollowUpDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  onOpenSession,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onOpenSession: (sessionId: Id<"conversations">) => void;
}) {
  const [tab, setTab] = useState<SmsDialogTab>("contacts");
  const [statusFilter, setStatusFilter] = useState<ConsentStatusFilter>("opted_in");
  const [search, setSearch] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [guestName, setGuestName] = useState("");
  const [selectedSender, setSelectedSender] = useState("");
  const [consentSource, setConsentSource] = useState<SmsConsentRecordSource>("in_person");
  const [wordingConfirmed, setWordingConfirmed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const phoneFieldId = useId();
  const nameFieldId = useId();
  const senderFieldId = useId();
  const sourceFieldId = useId();
  const wordingFieldId = useId();

  const config = useQuery(api.messaging.smsPilot.getPilotConfig, open ? {} : "skip");
  const contacts = useQuery(
    api.messaging.smsPilot.listConsentedContacts,
    open ? { status: statusFilter, ...(search.trim() ? { search: search.trim() } : {}) } : "skip",
  );
  const recordConsent = useMutation(api.messaging.smsPilot.recordSmsConsent);
  const startFollowUp = useMutation(api.messaging.smsPilot.startSmsFollowUp);

  const activeSender = selectedSender || config?.defaultSender || config?.senders[0]?.address || "";
  const activeSenderInfo = config?.senders.find((item) => item.address === activeSender);
  const normalizedPhone = normalizeSmsDestination(phoneInput);

  // Each opening is numbered, and a request answers only the opening that sent it: one that finishes
  // after staff closed SMS (or closed and reopened it) can't close it, open a chat or show a message.
  // It still frees the buttons, and a saved consent still clears its form so it can't be sent twice.
  const opening = useRef(0);
  useLayoutEffect(() => {
    opening.current += 1;
  }, [open]);
  // A new opening starts without the last one's messages; draft fields, tab and filters stay.
  const [shownOpen, setShownOpen] = useState(open);
  if (shownOpen !== open) {
    setShownOpen(open);
    if (open) {
      setError(null);
      setNotice(null);
    }
  }

  async function run<T>(key: string, request: () => Promise<T>, onResult: (result: T, current: boolean) => void, failure: string) {
    const sentFrom = opening.current;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      const result = await request();
      onResult(result, sentFrom === opening.current);
    } catch (err) {
      if (sentFrom === opening.current) setError(errorText(err, failure));
    } finally {
      setBusyKey((current) => (current === key ? null : current));
    }
  }

  function handleStartFollowUp(consentId: Id<"smsConsents">) {
    return run(consentId, () => startFollowUp({ consentId }), (result, current) => {
      if (!current) return;
      onOpenChange(false);
      onOpenSession(result.sessionId);
    }, "Could not start SMS follow-up.");
  }

  function handleOptOut(phone: string, accountAddress: string, consentId: Id<"smsConsents">) {
    return run(
      `optout:${consentId}`,
      () => recordConsent({ phone, accountAddress, status: "opted_out", source: "staff_opt_out" }),
      (_result, current) => {
        if (current) setNotice(`Opt-out recorded for ${phone}. Outbound SMS to this number is now blocked.`);
      },
      "Could not record SMS opt-out.",
    );
  }

  function handleRecordConsent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!normalizedPhone || !activeSender || !wordingConfirmed) return;
    return run("record", () => recordConsent({
      phone: normalizedPhone,
      accountAddress: activeSender,
      status: "opted_in",
      source: consentSource,
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
      ...(guestName.trim() ? { guestName: guestName.trim() } : {}),
    }), (result, current) => {
      setPhoneInput("");
      setGuestName("");
      setWordingConfirmed(false);
      if (!current) return;
      setStatusFilter("opted_in");
      setTab("contacts");
      setNotice(`SMS consent recorded for ${result.phoneE164} on ${result.accountAddress}.`);
    }, "Could not save SMS consent.");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setError(null);
        setNotice(null);
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>SMS pilot follow-ups</DialogTitle>
          <DialogDescription>
            Staff-approved SMS only. Every send requires recorded per-resort consent bound to the exact E.164 number.
          </DialogDescription>
        </DialogHeader>

        {config ? (
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone={config.replyEnabled && config.credentialsConfigured ? "success" : "warning"}
                label={config.replyEnabled && config.credentialsConfigured ? "Pilot sending enabled" : "Pilot sending off"}
              />
              <StatusBadge
                tone={config.inboundEnabled ? "info" : "muted"}
                label={config.inboundEnabled ? "Inbound webhook on" : "Inbound webhook off"}
              />
            </div>
            {config.senders.length > 0 ? (
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {config.senders.map((sender) => (
                  <li
                    key={sender.address}
                    className="inline-flex items-center gap-1.5 font-medium"
                  >
                    <span>{sender.address}</span>
                    <span className="text-muted-foreground">
                      · {sender.capability === "two_way" ? "Two-way verified number" : "One-way route"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <div>
                <p className="text-destructive">Off: no sender is set up.</p>
                <TechnicalDetails>Not set: SMS_CHANNEL_SENDERS</TechnicalDetails>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Loading SMS pilot settings…</p>
        )}

        <SegmentedTabs
          tabs={[
            { value: "contacts", label: "Consented contacts" },
            { value: "record", label: "Record consent" },
          ]}
          value={tab}
          onValueChange={(value) => {
            setTab(value as SmsDialogTab);
            setError(null);
          }}
          label="SMS follow-up view"
          fill
        />

        {error ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className={cn("rounded-md border px-3 py-2 text-xs", TONES.success.bg, TONES.success.border, TONES.success.text)}>
            {notice}
          </p>
        ) : null}

        {tab === "contacts" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* Its own full-width line when there's no room beside the tabs (phones). */}
              <div className="relative min-w-0 flex-[1_1_14rem]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search guest name or phone"
                  aria-label="Search consented SMS contacts"
                  className="h-9 pl-8 text-sm"
                />
              </div>
              <SegmentedTabs
                tabs={[
                  { value: "opted_in", label: "Opted in" },
                  { value: "opted_out", label: "Opted out" },
                  { value: "all", label: "All" },
                ]}
                value={statusFilter}
                onValueChange={(value) => setStatusFilter(value as ConsentStatusFilter)}
                label="Consent status"
              />
            </div>

            {contacts === undefined ? (
              <p className="py-4 text-center text-xs text-muted-foreground">Loading contacts…</p>
            ) : contacts.length === 0 ? (
              <div className="py-4 text-center text-xs text-muted-foreground">
                <p>No SMS contacts match this filter.</p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="mt-2 gap-1 max-sm:h-11"
                  onClick={() => setTab("record")}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  Record SMS consent
                </Button>
              </div>
            ) : (
              <ul className="-mx-6 divide-y divide-border border-y border-border">
                {contacts.map((contact) => {
                  const optedIn = contact.status === "opted_in";
                  return (
                    <li
                      key={contact._id}
                      className="flex flex-wrap items-center justify-between gap-2 px-6 py-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm text-foreground">
                            {contact.guestName || contact.phoneE164}
                          </span>
                          <StatusBadge
                            tone={optedIn ? "success" : "danger"}
                            label={optedIn ? "Opted in" : "Opted out"}
                          />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          <span className="font-mono">{contact.phoneE164}</span> · via {contact.accountAddress} (
                          {contact.senderCapability === "two_way" ? "Two-way" : "One-way"})
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {sourceDisplayLabel(contact.source)} · {formatDateTime(contact.updatedAt)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {optedIn ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="max-sm:h-11"
                              disabled={!contact.senderConfigured || busyKey !== null}
                              onClick={() => void handleStartFollowUp(contact._id)}
                            >
                              {contact.existingSessionId ? "Open SMS" : "Start SMS"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="max-sm:h-11 sm:-mr-3"
                              disabled={busyKey !== null}
                              onClick={() => void handleOptOut(contact.phoneE164, contact.accountAddress, contact._id)}
                            >
                              Record opt-out
                            </Button>
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-destructive">
                            <ShieldAlert className="size-3.5" aria-hidden="true" />
                            Blocked
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(event) => void handleRecordConsent(event)}>
            <div className="grid gap-1.5">
              <Label htmlFor={phoneFieldId}>Guest phone number (bound to exact E.164)</Label>
              <Input
                id={phoneFieldId}
                value={phoneInput}
                onChange={(event) => setPhoneInput(event.target.value)}
                placeholder="+66 81 234 5678 or 081-234-5678"
                required
              />
              <p className="text-xs text-muted-foreground">
                {phoneInput.trim()
                  ? normalizedPhone
                    ? `Will bind consent strictly to ${normalizedPhone}`
                    : "Enter a valid Thai local or international E.164 phone number."
                  : "Consent never transfers if the guest later changes phone numbers."}
              </p>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor={nameFieldId}>Guest name (optional)</Label>
              <Input
                id={nameFieldId}
                value={guestName}
                onChange={(event) => setGuestName(event.target.value)}
                placeholder="e.g. Hana Tanaka"
                maxLength={80}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={senderFieldId}>Resort SMS sender route</Label>
                <SelectField
                  id={senderFieldId}
                  value={activeSender}
                  onValueChange={setSelectedSender}
                  disabled={!config?.senders.length}
                  options={(config?.senders ?? []).map((sender) => ({
                    value: sender.address,
                    label: `${sender.address} (${sender.capability === "two_way" ? "Two-way" : "One-way"})`,
                  }))}
                  className="h-9 text-sm"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={sourceFieldId}>How permission was given</Label>
                <SelectField
                  id={sourceFieldId}
                  value={consentSource}
                  onValueChange={(value) => setConsentSource(value as SmsConsentRecordSource)}
                  options={SMS_CONSENT_SOURCES.map((source) => ({
                    value: source,
                    label: SMS_CONSENT_SOURCE_LABELS[source],
                  }))}
                  className="h-9 text-sm"
                />
              </div>
            </div>

            {activeSenderInfo?.capability === "one_way" ? (
              <p className={cn("rounded-md border px-3 py-2 text-xs", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
                One-way route ({activeSenderInfo.address}): guests cannot reply STOP by SMS.
                {config?.helpContact ? ` Outbound messages must visibly include ${config.helpContact} for opt-out, ` : " Configure SMS_HELP_CONTACT so outbound messages include a staffed opt-out route, "}
                and record opt-outs here immediately when requested.
              </p>
            ) : null}

            <div className="space-y-2 border-l-2 border-border pl-3 text-xs">
              <p className="font-medium text-foreground">Wording shown or read to guest ({SMS_CONSENT_WORDING_V1.version})</p>
              <p className="leading-5 text-muted-foreground">{SMS_CONSENT_WORDING_V1.text}</p>
              <label htmlFor={wordingFieldId} className="flex items-start gap-2 pt-1 text-foreground">
                <input
                  id={wordingFieldId}
                  type="checkbox"
                  checked={wordingConfirmed}
                  onChange={(event) => setWordingConfirmed(event.target.checked)}
                  className="mt-0.5 size-4 rounded border-input"
                />
                <span>Guest agreed to SMS follow-ups for this exact E.164 phone number.</span>
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="submit"
                disabled={!normalizedPhone || !activeSender || !wordingConfirmed || busyKey !== null}
                className="gap-1.5"
              >
                <ShieldCheck className="size-4" aria-hidden="true" />
                Save SMS consent
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
