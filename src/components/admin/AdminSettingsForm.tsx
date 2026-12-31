import { SetupRow } from "@/components/admin/notifications/SetupRow";
import { TechnicalDetails } from "@/components/admin/TechnicalDetails";
import { Switch } from "@/components/ui/switch";
import { staffDateTime } from "@/shared/format/dates";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import {
  CHAT_CHANNEL_LABELS,
  CHAT_REPLY_LIMIT_RANGES,
  validateSettingsInput,
} from "convex/shared/siteSettings";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoTip } from "@/components/ui/info-tip";
import { Combobox, ComboboxInput, ComboboxContent, ComboboxList, ComboboxItem, ComboboxEmpty } from "@/components/ui/combobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TimePicker } from "@/components/ui/time-picker";
import { Input } from "@/components/ui/input";
import { FieldLabel as Label } from "@/components/ui/label";
import { Toast } from "@/components/ui/toast";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { AiModelsCard } from "./AiModelsCard";
import { useConfirm } from "./ConfirmDialog";
import { HistoryDisclosure, RecordHistoryPanel, type HistoryEntry } from "./RecordHistoryPanel";
import { useStaffAccess } from "./staff-access";
import { ChoiceGroup, NumberField } from "./marketing/MarketingBits";
import { bedsText } from "./massage-rules";
import { restoredSwitchesNote } from "./WebsiteSettings";
import { personLabel } from "./person-label";
import { Panel } from "./AdminSettingsPanel";
import {
  FAST_REPLIES_COST,
  SECTIONS,
  TODAYS_EMAIL_FIELDS,
  formatCompareValue,
  formatTimerMinutes,
  toInput,
  type FieldDef,
  type Section,
  type SettingsRecord,
} from "./admin-settings-sections";

function FastRepliesCard({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const id = "settings-ai-fastReplies";
  return (
    <Card className="p-5 lg:p-6">
      <label htmlFor={id} className="flex min-h-11 items-center justify-between gap-4">
        <span className="grid gap-1">
          <span id={`${id}-label`} className="text-[15px] font-semibold">Fast replies</span>
          <span id={`${id}-cost`} className="text-[13px] leading-5 text-muted-foreground">2× OpenAI token rates</span>
        </span>
        <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={`${id}-cost`} />
      </label>
    </Card>
  );
}

function EmailPreview({ sender, footer, recipient, unavailable }: { sender: string; footer: string; recipient: string; unavailable: boolean }) {
  const sendTestEmail = useAction(api.settings.emails.sendTestEmail);
  const confirm = useConfirm();
  const pending = useRef(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  async function send() {
    if (!recipient || unavailable || pending.current) return;
    pending.current = true;
    setSending(true);
    setResult(null);
    try {
      const accepted = await confirm({
        title: "Send a test email?",
        description: `Send to ${recipient} using the saved email settings.`,
        confirmLabel: "Send test email",
      });
      if (accepted) setResult(await sendTestEmail({ expectedRecipient: recipient }));
    } catch (error) {
      setResult({ ok: false, message: errorText(error, "Could not send the test email.") });
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return (
    <Disclosure label="Email preview" className="border-t border-border">
      <div className="grid gap-3 text-sm [overflow-wrap:anywhere]">
        <div>
          <p className="font-medium">From {sender}</p>
          <p className="text-muted-foreground">Sample booking confirmation</p>
        </div>
        <p>Your villa stay is confirmed. We look forward to welcoming you.</p>
        {footer ? <p className="whitespace-pre-wrap text-muted-foreground">{footer}</p> : null}
        {recipient ? <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={unavailable || sending} onClick={() => void send()}>
            {sending ? <Spinner label="Sending" /> : null}Send test email
          </Button>
          <p className="text-xs text-muted-foreground">{unavailable ? "Save or review changes before sending." : `Test recipient: ${recipient}`}</p>
        </div> : null}
        {result ? <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-muted-foreground" : "text-destructive"}>{result.message}</p> : null}
      </div>
    </Disclosure>
  );
}

/** More of the same page with changes of its own: the one Save bar saves and discards them too. */
export type AlsoSaved = {
  dirty: boolean; blocked: boolean; problem: string | null; note: ReactNode;
  save: () => Promise<void>; discard: () => void;
  /** Above and below today's emails. */
  before: ReactNode; after: ReactNode;
};

const READ_ONLY_FIELDS = "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 [&[data-readonly]_input]:opacity-100 [&[data-readonly]_textarea]:opacity-100 [&[data-readonly]_button]:opacity-100 [&[data-readonly]_input]:text-foreground [&[data-readonly]_textarea]:text-foreground";

export function SettingsForm({ section, settings, readOnly = false, onDirtyChange, todaysEmails = false, also }: {
  section: Section; settings: SettingsRecord; readOnly?: boolean; onDirtyChange: (dirty: boolean) => void;
  /** Email section: show when today's timed emails go. */
  todaysEmails?: boolean;
  also?: AlsoSaved;
}) {
  const config = SECTIONS[section];
  const pending = useRef(false);
  const currentSettings = useRef(settings);
  useEffect(() => { currentSettings.current = settings; }, [settings]);
  const update = useMutation(api.settings.settings.update);
  const restore = useMutation(api.settings.settings.restore);
  const confirm = useConfirm();
  const account = useStaffAccess();
  const aiModels = useQuery(api.settings.settings.aiModels, section === "ai" ? {} : "skip");
  // Only OpenAI has them; the saved choice stays for when it answers again.
  const hasFastReplies = Boolean(aiModels?.fastReplies);
  const [revision, setRevision] = useState(settings.revision);
  const [savedValues, setSavedValues] = useState(() => config.values(settings));
  const [values, setValues] = useState(() => config.values(settings));
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  // `further`: the error is about the changes further up the page, and goes with them.
  const [state, setState] = useState<{ saving: boolean; saved: boolean; error: string; further?: boolean }>({ saving: false, saved: false, error: "" });

  const errors = validateSettingsInput(toInput(section, values)).errors;
  const errorFor = (name: string) => {
    const key = section === "business" || name.startsWith("chatReplyLimits.") ? name
      : TODAYS_EMAIL_FIELDS.some((field) => field.name === name) ? `bookingRules.${name}` : `${section}.${name}`;
    return submitted || touched.has(name) ? errors[key] : undefined;
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || readOnly || (also?.dirty && also.blocked)) return;
    // With changes only further up the page, these fields are left as they are.
    const own = dirty || !also?.dirty;
    setSubmitted(true);
    if (own && Object.keys(errors).length) {
      const form = event.currentTarget;
      setState({ saving: false, saved: false, error: "Fix the highlighted fields and save again." });
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    pending.current = true;
    setState({ saving: true, saved: false, error: "" });
    let further = false;
    try {
      if (own) {
        const payload = (section === "bookingRules" || section === "email") && dirty
          ? toInput(section, values, savedValues)
          : toInput(section, values);
        await update({ ...payload, expectedRevision: revision });
        setRevision(revision + 1);
        setSavedValues(values);
      }
      further = true;
      await also?.save();
      setState({ saving: false, saved: true, error: "" });
    } catch (err) {
      setState({ saving: false, saved: false, error: errorText(err, "Could not save settings."), further });
    } finally {
      pending.current = false;
    }
  }

  const dirty = JSON.stringify(values) !== JSON.stringify(savedValues);
  const usingDefaults = section === "business" && !settings.updatedAt && revision === settings.revision;
  const anyDirty = dirty || Boolean(also?.dirty);
  const saveError = state.further && !also?.dirty ? "" : state.error;
  const showSaveBar = !readOnly && (anyDirty || Boolean(saveError));
  const barError = saveError || also?.problem || "";
  useEffect(() => { onDirtyChange(anyDirty && !readOnly); return () => onDirtyChange(false); }, [anyDirty, readOnly, onDirtyChange]);
  useEffect(() => {
    if (!state.saved) return;
    const timer = window.setTimeout(() => setState((current) => ({ ...current, saved: false })), 2500);
    return () => window.clearTimeout(timer);
  }, [state.saved]);
  async function applyHistory(entry: HistoryEntry, side: "before" | "after") {
    if (pending.current || dirty) return;
    const snapshot: unknown = entry[side];
    // Only the AI tab knows whether the switch does anything; the others warn to be safe.
    const restoresFast = aiModels?.fastReplies !== false && !settings.ai.fastReplies && typeof snapshot === "object" && snapshot !== null
      && (snapshot as { ai?: { fastReplies?: unknown } }).ai?.fastReplies === true;
    const ok = await confirm({
      title: "Restore settings to before this change?",
      description: `This puts every settings tab back as it was before this change: business, booking rules, AI assistant and email, not just this tab. Extra AI instructions stay as they are.${restoredSwitchesNote(snapshot, settings)}${restoresFast ? ` This turns fast replies back on. ${FAST_REPLIES_COST}` : ""}`,
      confirmLabel: "Restore settings",
    });
    if (!ok || pending.current) return;
    pending.current = true;
    setState({ saving: true, saved: false, error: "" });
    try {
      const restored = await restore({ historyId: entry._id, expectedRevision: revision, side });
      setValues(config.values(restored));
      setSavedValues(config.values(restored));
      setRevision(restored.revision);
      setState({ saving: false, saved: true, error: "" });
    } catch (err) {
      setState({ saving: false, saved: false, error: errorText(err, "Could not apply configuration.") });
    } finally {
      pending.current = false;
    }
  }

  async function toggleFastReplies(on: boolean) {
    if (on && !(await confirm({ title: "Turn on fast replies?", description: FAST_REPLIES_COST, confirmLabel: "Turn on fast replies" }))) return;
    setValues((current) => ({ ...current, fastReplies: String(on) }));
    setState((current) => ({ ...current, saved: false }));
  }

  const fields = config.fields(settings);
  const replyFields: FieldDef[] = Object.entries(CHAT_REPLY_LIMIT_RANGES).map(([key, [min, max]]) => ({
    name: `chatReplyLimits.${key}`,
    label: key === "perChat" ? "Each chat" : CHAT_CHANNEL_LABELS[key as keyof typeof CHAT_CHANNEL_LABELS],
    type: "number",
    unit: "per hour",
    min, max,
    hint: key === "perChat" ? "Stops one guest from using up a channel’s allowance." : undefined,
  }));
  const sectionFieldLabels = new Map<string, string>([
    ...fields.map((field) => [field.name, field.label] as const),
    ...(section === "ai"
      ? [...(hasFastReplies ? [["fastReplies", "Fast replies"] as const] : []), ...replyFields.map((field) => [field.name, field.label] as const)]
      : []),
  ]);
  const latestValues = config.values(settings);
  const isStale = settings.revision > revision;
  const affectedFields = isStale
    ? [...sectionFieldLabels.entries()]
        .filter(([name]) => latestValues[name] !== savedValues[name] || values[name] !== savedValues[name])
        .map(([name, label]) => ({
          name,
          label,
          latest: latestValues[name],
          draft: values[name],
          saved: savedValues[name],
        }))
    : [];
  const serverChangedThisSection = affectedFields.some((item) => item.latest !== item.saved);

  async function loadCurrentSettings() {
    if (state.saving) return;
    if (dirty) {
      const localChanges = affectedFields.filter((item) => item.draft !== item.saved).map((item) => item.label);
      const summary = localChanges.length ? `This discards your unsaved edits to ${localChanges.join(", ")}.` : "This discards your unsaved edits.";
      const ok = await confirm({
        title: "Replace your draft with current settings?",
        description: `${summary} Saving after loading will still check the current settings revision.`,
        confirmLabel: "Replace my draft with current settings",
        cancelLabel: "Keep editing",
      });
      if (!ok) return;
      if (currentSettings.current.revision !== settings.revision) {
        setState({ saving: false, saved: false, error: "Settings changed again. Review the latest values before replacing your draft." });
        return;
      }
    }
    const current = currentSettings.current;
    const latest = config.values(current);
    setValues(latest);
    setSavedValues(latest);
    setRevision(current.revision);
    setTouched(new Set());
    setSubmitted(false);
    setState({ saving: false, saved: false, error: "" });
  }

  const emailFallbackContext =
    section === "email" && !values.ownerNotificationEmail.trim()
      ? !readOnly && settings.defaultOwnerNotificationEmail
        ? `Sent to the default address: ${settings.defaultOwnerNotificationEmail}`
        : !readOnly && settings.defaultOwnerNotificationConfigured === false
          ? "Off: no default address is set up. Enter an address above."
          : "Sent to the default address."
      : null;

  const setValue = (name: string, value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
    setState((current) => ({ ...current, saved: false }));
  };
  const renderField = (field: FieldDef) => {
    const id = `settings-${section}-${field.name}`;
    if (field.type === "count") return (
      <div key={field.name} role="group" aria-label={field.label} className={cn("grid min-w-0 content-start justify-items-start gap-2", field.wide && "sm:col-span-2")}>
        <p className="flex items-center gap-1.5 text-sm font-medium leading-none">{field.label}{field.hint ? <InfoTip label={`About ${field.label.toLowerCase()}`}>{field.hint}</InfoTip> : null}</p>
        <QuantityStepper
          value={Number(values[field.name])} max={field.max ?? 99} formatValue={bedsText} disabled={state.saving || readOnly}
          onChange={(value) => setValue(field.name, String(value))} decreaseLabel="One bed less" increaseLabel="One bed more"
        />
      </div>
    );
    if (field.type === "choice") return (
      <div key={field.name} className={cn("min-w-0", field.wide && "sm:col-span-2")}>
        <ChoiceGroup name={id} label={field.label} value={values[field.name]} options={field.options ?? []} onChange={(value) => setValue(field.name, value)} columns="lg:grid-cols-3" />
      </div>
    );
    const error = errorFor(field.name);
    const showEmailFallback = section === "email" && field.name === "ownerNotificationEmail" && emailFallbackContext;
    const describedBy = [field.unit && `${id}-unit`, showEmailFallback && `${id}-fallback`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
    const common = {
      id,
      name: field.name,
      min: field.min,
      max: field.max,
      step: field.type === "number" ? 1 : undefined,
      disabled: state.saving,
      value: values[field.name] ?? "",
      placeholder: field.placeholder,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describedBy,
      onChange: (event: { target: { value: string } }) => setValue(field.name, event.target.value),
      onBlur: () => setTouched((current) => new Set(current).add(field.name)),
    };
    return (
      <div key={field.name} className={cn("grid min-w-0 content-start gap-2", field.unit && "gap-3", field.wide && "sm:col-span-2")}>
        <span className="flex items-center gap-1.5">
          <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
            {field.label}
            {!field.required && section === "business" ? <span className="text-xs font-normal text-muted-foreground"> (optional)</span> : null}
          </Label>
          {field.hint ? <InfoTip label={`About ${field.label.toLowerCase()}`}>{field.hint}</InfoTip> : null}
        </span>
        {field.type === "textarea" ? (
          <Textarea {...common} className={cn("min-h-24", error && "border-destructive")} />
        ) : field.name === "currency" ? (
          <Select value={common.value} onValueChange={(value) => common.onChange({ target: { value } })} disabled={state.saving || readOnly}>
            <SelectTrigger id={id} aria-label={field.label} aria-invalid={Boolean(error)} aria-describedby={describedBy} onBlur={common.onBlur} className="w-full font-normal"><SelectValue /></SelectTrigger>
            <SelectContent>{Array.from(new Set([common.value, "THB", "USD", "EUR"].filter(Boolean))).map((currency) => <SelectItem key={currency} value={currency}>{currency}</SelectItem>)}</SelectContent>
          </Select>
        ) : field.name === "timezone" ? (
          <Combobox items={Array.from(new Set([common.value, ...Intl.supportedValuesOf("timeZone")].filter(Boolean)))} value={common.value} onValueChange={(value) => { if (value) common.onChange({ target: { value } }); }} disabled={state.saving || readOnly}>
            <ComboboxInput containerClassName="m-0" id={id} aria-label={field.label} aria-invalid={Boolean(error)} aria-describedby={describedBy} onBlur={common.onBlur} />
            <ComboboxContent><ComboboxEmpty className="p-3 text-sm text-muted-foreground">No time zones found.</ComboboxEmpty><ComboboxList>{(zone: string) => <ComboboxItem key={zone} value={zone} className="pointer-coarse:min-h-11">{zone}</ComboboxItem>}</ComboboxList></ComboboxContent>
          </Combobox>
        ) : field.type === "time" ? (
          <TimePicker
            id={id}
            name={field.name}
            label={field.label}
            value={common.value}
            onValueChange={(value) => common.onChange({ target: { value } })}
            onBlur={common.onBlur}
            aria-invalid={Boolean(error)}
            aria-describedby={describedBy}
            disabled={state.saving || readOnly}
            variant="compact"
            allowEmpty={!field.required}
            placeholder={field.name === "sameDayCutoff" ? "No cutoff" : undefined}
          />
        ) : field.unit ? (
          <>
            <div className="sm:max-w-56">
              <NumberField {...common} suffix={field.unit} className={cn("pr-28", error && "border-destructive")} />
            </div>
            <span id={`${id}-unit`} className="sr-only">{field.unit === "min" ? "minutes" : field.unit}</span>
          </>
        ) : (
          <Input
            {...common}
            type={field.type ?? "text"}
            inputMode={field.type === "number" ? "numeric" : undefined}
            className={cn(error && "border-destructive")}
          />
        )}
        {showEmailFallback ? (
          <p id={`${id}-fallback`} className="text-xs leading-5 text-muted-foreground">
            {emailFallbackContext}
          </p>
        ) : null}
        {showEmailFallback && (readOnly || !settings.defaultOwnerNotificationEmail) ? (
          <TechnicalDetails>OWNER_NOTIFICATION_EMAIL, under Channels → Backend services</TechnicalDetails>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  };
  const businessGroups = [
    { title: "Identity", description: "The name and welcome guests see", names: ["businessName", "tagline"] },
    { title: "Contact", description: "Where guests can reach your team", names: ["contactEmail", "contactPhone", "whatsapp", "lineId", "lineUrl"] },
    { title: "Location & currency", description: "Your address, local currency and time", names: ["address", "currency", "timezone"] },
    { title: "Check-in, check-out & policy", description: "Arrival times and cancellation terms", names: ["checkInTime", "checkOutTime", "cancellationPolicy"] },
  ];
  const bookingRuleGroups = [
    {
      title: "Reservation and chat timers",
      description: `Awaiting payment: ${formatTimerMinutes(values.unpaidHoldMinutes)} · Chat quote confirmation: ${formatTimerMinutes(values.chatQuoteValidityMinutes)}`,
      names: ["unpaidHoldMinutes", "chatQuoteValidityMinutes"],
    },
    {
      title: "Stay limits",
      names: ["minNights", "maxAdvanceDays", "sameDayCutoff"],
    },
    {
      title: "Booking limits",
      description: "Villa and service bookings each have their own hourly count",
      names: ["guestBookingsPerHour", "siteBookingsPerHour"],
    },
    {
      title: "Massages",
      // Without a number they are never full; what was chosen comes back with one.
      names: Number(values.beds) > 0 ? ["beds", "whenBedsFull", "firstPlace"] : ["beds", "firstPlace"],
    },
  ];

  const noDefault = !savedValues.ownerNotificationEmail?.trim() && settings.defaultOwnerNotificationConfigured === false;
  const senderRows = section !== "email" ? [] : [
    { title: "Sender identity", names: ["fromName", "footer"], need: Boolean(errorFor("fromName") || errorFor("footer")), state: values.fromName?.trim() || "Same as business name" },
    {
      title: "Alerts to you", names: ["ownerNotificationEmail"], need: noDefault || Boolean(errorFor("ownerNotificationEmail")),
      state: values.ownerNotificationEmail?.trim() ? (readOnly ? "Sent to your address" : values.ownerNotificationEmail.trim()) : noDefault ? "Off: no address" : "Sent to the default address",
    },
  ];

  return (
    <Panel title={config.title} description={config.description} grouped>
      <form onSubmit={submit} noValidate className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5", showSaveBar && "pb-20")}>
      {isStale ? (
        <Alert variant="warning" data-testid="stale-settings-alert">
          <AlertDescription className="grid gap-2">
            <p>Settings changed on another device. {dirty ? "Your draft is retained." : "Review the updated values before continuing."}</p>
            <details open className="rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Review changes on another device
              </summary>
              {affectedFields.length > 0 ? (
                <dl className="mt-2 grid gap-1.5 text-muted-foreground">
                  {affectedFields.map((item) => (
                    <div key={item.name} className="grid gap-0.5">
                      <dt className="font-semibold text-foreground">{item.label}</dt>
                      <dd className="break-words [overflow-wrap:anywhere]">
                        Current: {formatCompareValue(item.name, item.latest)} · Your draft: {formatCompareValue(item.name, item.draft)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {!serverChangedThisSection ? (
                <p className="mt-2 text-muted-foreground">The newer save updated another settings tab.</p>
              ) : null}
              <div className="mt-3">
                <Button type="button" variant="outline" size="sm" disabled={state.saving} onClick={() => void loadCurrentSettings()}>
                  {dirty ? "Replace my draft with current settings" : "Load current settings"}
                </Button>
              </div>
            </details>
          </AlertDescription>
        </Alert>
      ) : null}
        {also?.before}
        {todaysEmails ? (
          <fieldset disabled={readOnly} data-readonly={readOnly || undefined} className={READ_ONLY_FIELDS}>
            <Card role="region" aria-label="Emails guests get now" className="grid min-w-0 gap-3 p-4 sm:p-5 lg:p-6">
              <h3 className="text-lg font-semibold">Emails guests get now</h3>
              <div className="grid gap-4 sm:grid-cols-2">{TODAYS_EMAIL_FIELDS.map(renderField)}</div>
            </Card>
          </fieldset>
        ) : null}
        {also ? <fieldset disabled={state.saving} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">{also.after}</fieldset> : null}
        {/* Read-only for managers: the fields show the settings, and nothing can be saved. */}
        <fieldset disabled={readOnly} data-readonly={readOnly || undefined} className={READ_ONLY_FIELDS}>
          {section === "business" ? businessGroups.map((group) => (
            <Card key={group.title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 p-5 lg:grid-cols-[1fr_2fr] lg:gap-8 lg:p-6">
              <header className="min-w-0">
                <h3 className="text-balance text-[15px] font-semibold">{group.title}</h3>
                <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{group.description}</p>
              </header>
              <div className="grid min-w-0 content-start grid-cols-[minmax(0,1fr)] gap-x-5 gap-y-5 sm:grid-cols-2">{fields.filter((field) => group.names.includes(field.name)).map(renderField)}</div>
            </Card>
          )) : section === "bookingRules" ? bookingRuleGroups.map((group) => (
            <Card key={group.title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 p-5 lg:grid-cols-[1fr_2fr] lg:gap-8 lg:p-6">
              <header className="min-w-0">
                <h3 className="text-balance text-[15px] font-semibold">{group.title}</h3>
                {group.description ? <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{group.description}</p> : null}
              </header>
              <div className="grid min-w-0 content-start grid-cols-[minmax(0,1fr)] gap-x-5 gap-y-5 sm:grid-cols-2">{fields.filter((field) => group.names.includes(field.name)).map(renderField)}</div>
            </Card>
          )) : section === "email" ? (
            <Card className="grid min-w-0 gap-4 p-4 sm:p-5 lg:p-6">
              {/* Closed rows that say where they stand; one that needs something is open and first. */}
              <div className="flex min-w-0 flex-col divide-y divide-border">
                {senderRows.map((row) => (
                  <section key={row.title} aria-label={row.title} className={cn("min-w-0", row.need && "order-first")}>
                    <SetupRow title={row.title} state={row.state} need={row.need} unsaved={row.names.some((name) => values[name] !== savedValues[name])}>
                      <div className="grid gap-4 sm:grid-cols-2">{fields.filter((field) => row.names.includes(field.name)).map(renderField)}</div>
                    </SetupRow>
                  </section>
                ))}
              </div>
              <EmailPreview
                sender={values.fromName.trim() || settings.businessName}
                footer={values.footer}
                recipient={readOnly ? "" : savedValues.ownerNotificationEmail.trim() || settings.defaultOwnerNotificationEmail || account.email || ""}
                unavailable={dirty || isStale || state.saving}
              />
            </Card>
          ) : <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 p-5 sm:grid-cols-2 lg:p-6">
            {fields.map(renderField)}
            <Disclosure label="Example guest reply" className="border-t border-border sm:col-span-2">
              <div className="grid gap-1.5 text-sm">
                <p className="text-muted-foreground">Illustrative reply using the saved check-in time.</p>
                <p className="font-medium">What time can I check in?</p>
                <p>Check-in starts at {settings.checkInTime} resort time. Let us know if you plan to arrive early.</p>
              </div>
            </Disclosure>
          </Card>}
          {section === "ai" ? <AiModelsCard models={aiModels} /> : null}
          {hasFastReplies ? <FastRepliesCard
            checked={values.fastReplies === "true"}
            disabled={state.saving || readOnly}
            onChange={(on) => { void toggleFastReplies(on); }}
          /> : null}
          {section === "ai" ? <Card role="region" aria-label="Reply limits" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 p-5 lg:p-6">
            <header className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[15px] font-semibold">Reply limits</h3>
                <InfoTip label="About reply limits">The five channel allowances add together; each chat also has its own limit. Website messages count during staff replies; other channels pause counting while staff take over. Changes apply from the next message, and each limit value has its own hourly count. At the limit, website guests keep their unsent draft; messages from other channels still reach your inbox without an AI reply.</InfoTip>
              </div>
              <output className="mt-1 block text-[13px]">
                Channel total: {Object.keys(CHAT_CHANNEL_LABELS).reduce((total, key) => total + (Number(values[`chatReplyLimits.${key}`]) || 0), 0).toLocaleString()} guest messages/hour
              </output>
              <p className="mt-1 text-[13px] leading-5 text-muted-foreground">Default total: 2,500 guest messages/hour across five channels</p>
            </header>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">{replyFields.map(renderField)}</div>
          </Card> : null}
        </fieldset>

      <Card className="min-w-0 px-5 py-3 lg:px-6 [&>details]:border-t-0">
        <HistoryDisclosure hint={settings.updatedAt ? `Last saved ${staffDateTime(settings.updatedAt)}${settings.updatedByEmail ? ` by ${personLabel(settings.updatedByEmail)}` : ""}` : usingDefaults ? "Using built-in defaults" : undefined}>
          {dirty && !readOnly ? <p className="text-xs text-muted-foreground">Save or discard your changes first.</p> : null}
          <RecordHistoryPanel
            entityType="settings"
            entityId="default"
            title="Settings history"
            restoreLabel="Restore settings to before this"
            onRestore={readOnly ? undefined : applyHistory}
            disabled={state.saving || dirty || settings.revision > revision}
          />
        </HistoryDisclosure>
        {usingDefaults && !readOnly ? <Button type="submit" variant="outline" disabled={state.saving || dirty} className="mb-2">{state.saving ? <Spinner label="Saving defaults" /> : null}Save defaults</Button> : null}
      </Card>

        {showSaveBar ? <StickyActionBar data-testid="settings-save-bar">
          <div className="mr-auto min-w-0 text-sm">
            <p role={barError ? "alert" : "status"} className={barError ? "text-destructive" : "text-muted-foreground"}>{barError || "Unsaved changes"}</p>
            {also?.note}
          </div>
          {anyDirty ? <Button type="button" variant="ghost" className="min-h-11" disabled={state.saving} onClick={() => { setValues(savedValues); setTouched(new Set()); setSubmitted(false); setState({ saving: false, saved: false, error: "" }); also?.discard(); }}>Discard</Button> : null}
          <Button type="submit" className="min-h-11" disabled={state.saving || Boolean(also?.dirty && also.blocked)}>{state.saving ? <Spinner label="Saving" className="text-current" /> : null}Save</Button>
        </StickyActionBar> : null}
      </form>
      {state.saved ? <Toast current={{ id: revision, message: "Saved" }} /> : null}
    </Panel>
  );
}
