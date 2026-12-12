import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { errorCode } from "@/lib/account/account-format";
import { useLocale, useTranslations } from "use-intl";
import { monthNameLong } from "@/shared/format/dates";
import { GuestContactChange } from "./GuestContactChange";
import { AccountGate, ManageSignIn } from "./AccountGate";
import { SignOutButton } from "./AccountShell";
import { fieldClass, LoadingBlock, Notice, SectionBoundary, SectionTitle } from "./AccountParts";
import { StayPreferencesSection, YourDataSection } from "./GuestSelfService";
import type { Consent, ConsentChannel, Profile } from "./account-types";

export function AccountSettings() {
  return <AccountGate>{() => <SettingsBody />}</AccountGate>;
}

function SettingsBody() {
  const t = useTranslations("Account");
  return (
    <div className="grid gap-10" data-testid="account-settings">
      <header className="grid gap-1">
        <h1 className="font-serif text-3xl font-semibold text-foreground md:text-4xl">{t("settingsTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("settingsIntro")}</p>
      </header>
      <div className="grid gap-10 md:grid-cols-2 md:gap-12">
        <SectionBoundary><ProfileSection /></SectionBoundary>
        <SectionBoundary><ConsentSection /></SectionBoundary>
        <SectionBoundary><StayPreferencesSection /></SectionBoundary>
      </div>
      <SectionBoundary><YourDataSection /></SectionBoundary>
      <section aria-labelledby="st-session" className="max-w-xl">
        <SectionTitle id="st-session">{t("signInAndPrivacy")}</SectionTitle>
        <p className="py-2 text-sm text-foreground">{t("signInManagedNote")}</p>
        <div className="flex flex-wrap gap-3">
          <ManageSignIn />
          <SignOutButton />
        </div>
      </section>
    </div>
  );
}

function ProfileSection() {
  const t = useTranslations("Account");
  const profile = useQuery(api.pos.guestAccount.profile, {});
  return (
    <section aria-labelledby="st-profile" className="grid content-start gap-4">
      <SectionTitle id="st-profile">{t("nameAndContact")}</SectionTitle>
      {profile === undefined ? <LoadingBlock label={t("loading")} /> : profile === null ? <Notice role="alert">{t("loadFailed")}</Notice> : (
        <>
          <NameForm profile={profile} />
          <dl className="grid">
            <ReadOnly label={t("email")} value={profile.email} />
            <ReadOnly label={t("phone")} value={profile.phone ?? t("notAdded")} />
          </dl>
          <GuestContactChange />
          <OccasionsForm profile={profile} />
        </>
      )}
    </section>
  );
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5 border-t border-border py-2.5 first:border-t-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-[15px] font-semibold text-foreground [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

/** The draft survives a failed save; a concurrent edit asks the guest to check the newer name. */
export function NameForm({ profile }: { profile: Profile }) {
  const t = useTranslations("Account");
  const update = useMutation(api.pos.guestAccount.updateName);
  const id = useId();
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const name = draft.text.trim();
    if (!name || name.length > 120) return setError(t("nameInvalid"));
    if (draft.revision !== profile.revision) {
      setDraft({ text: profile.name, revision: profile.revision });
      return setError(t("nameStale"));
    }
    setPending(true);
    setError("");
    try {
      await update({ name, expectedRevision: draft.revision });
      setDraft(null);
      setSaved(t("nameSaved"));
    } catch (failure) {
      setError(errorCode(failure) === "STALE" ? t("nameStale") : t("saveFailed"));
    } finally {
      setPending(false);
    }
  }

  if (!draft) {
    return (
      <div className="flex items-center justify-between gap-3">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-xs text-muted-foreground">{t("fullName")}</span>
          <b className="text-[15px] text-foreground [overflow-wrap:anywhere]">{profile.name}</b>
          <span className="text-xs text-emerald-800 dark:text-emerald-300" role="status">{saved}</span>
        </div>
        <Button type="button" variant="outline" className="min-h-11" aria-label={t("changeName")} onClick={() => { setDraft({ text: profile.name, revision: profile.revision }); setSaved(""); setError(""); }}>
          {t("change")}
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-2" data-testid="name-form">
      <label htmlFor={`${id}-name`} className="text-sm font-semibold text-foreground">{t("fullName")}</label>
      <input
        id={`${id}-name`}
        className={fieldClass}
        value={draft.text}
        maxLength={120}
        autoComplete="name"
        autoFocus
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint${error ? ` ${id}-err` : ""}`}
      />
      <span id={`${id}-hint`} className="text-xs text-muted-foreground">{t("nameHint")}</span>
      {error ? <p id={`${id}-err`} role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" className="min-h-11" disabled={pending}>{pending ? t("saving") : t("save")}</Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={() => { setDraft(null); setError(""); }}>{t("cancel")}</Button>
      </div>
    </form>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const pad = (n: number) => String(n).padStart(2, "0");

/** Month and day only (`MM-DD`): the resort never asks for a birth year. */
export function OccasionsForm({ profile }: { profile: Profile }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const save = useMutation(api.pos.guestAccount.setOccasions);
  type Fields = { birthday: string; anniversary: string };
  const [draft, setDraft] = useState<{ revision: number; fields: Partial<Fields> } | null>(null);
  const birthday = draft?.fields.birthday ?? profile.birthday ?? "";
  const anniversary = draft?.fields.anniversary ?? profile.anniversary ?? "";
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const monthName = (month: number) => monthNameLong(month, locale);
  const dirty = birthday !== (profile.birthday ?? "") || anniversary !== (profile.anniversary ?? "");

  function edit<K extends keyof Fields>(field: K, value: Fields[K]) {
    setDraft((current) => ({ revision: current?.revision ?? profile.occasionsRevision, fields: { ...current?.fields, [field]: value } }));
    setMessage(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft && draft.revision !== profile.occasionsRevision) {
      setDraft({ revision: profile.occasionsRevision, fields: draft.fields });
      setMessage({ tone: "error", text: t("occasionsStale") });
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      await save({ birthday: birthday || null, anniversary: anniversary || null, expectedRevision: draft?.revision ?? profile.occasionsRevision });
      setDraft(null);
      setMessage({ tone: "ok", text: t("occasionsSaved") });
    } catch (failure) {
      setMessage({ tone: "error", text: errorCode(failure) === "STALE" ? t("occasionsStale") : t("saveFailed") });
    } finally {
      setPending(false);
    }
  }

  const picker = (key: "birthday" | "anniversary", value: string, set: (next: string) => void) => {
    const [month = 0, day = 0] = value ? value.split("-").map(Number) : [];
    const update = (nextMonth: number, nextDay: number) => {
      if (!nextMonth) return set("");
      set(`${pad(nextMonth)}-${pad(Math.min(nextDay || 1, DAYS_IN[nextMonth - 1] ?? 31))}`);
    };
    return (
      <fieldset className="grid gap-1.5">
        <legend className="text-sm font-semibold text-foreground">{t(key)}</legend>
        <div className="flex gap-2">
          <SelectField
            aria-label={`${t(key)}: ${t("month")}`}
            data-testid={`occ-${key}-month`}
            className="min-h-11"
            value={String(month || "")}
            onValueChange={(value) => update(Number(value), day)}
            options={[{ value: "", label: t("notSet") }, ...MONTHS.map((m) => ({ value: String(m), label: monthName(m) }))]}
          />
          <SelectField
            aria-label={`${t(key)}: ${t("day")}`}
            data-testid={`occ-${key}-day`}
            className="min-h-11 max-w-24"
            value={String(day || "")}
            disabled={!month}
            onValueChange={(value) => update(month, Number(value))}
            options={month ? Array.from({ length: DAYS_IN[month - 1] ?? 31 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) })) : [{ value: "", label: "–" }]}
          />
        </div>
      </fieldset>
    );
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3 border-t border-border pt-4" data-testid="occasions-form">
      <p className="text-sm text-foreground">{t("occasionsIntro")}</p>
      {picker("birthday", birthday, (next) => edit("birthday", next))}
      {picker("anniversary", anniversary, (next) => edit("anniversary", next))}
      {message ? <p role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "text-sm text-destructive" : "text-sm text-emerald-800 dark:text-emerald-300"}>{message.text}</p> : null}
      <Button type="submit" variant="outline" className="min-h-11 justify-self-start" disabled={pending || !dirty}>{pending ? t("saving") : t("saveOccasions")}</Button>
    </form>
  );
}

function ConsentSection() {
  const t = useTranslations("Account");
  const consent = useQuery(api.pos.guestAccount.consent, {});
  return (
    <section aria-labelledby="st-consent" className="grid content-start gap-3">
      <SectionTitle id="st-consent">{t("offersTitle")}</SectionTitle>
      <p className="text-sm text-foreground">{t("offersIntro")}</p>
      {consent === undefined ? <LoadingBlock label={t("loading")} /> : consent === null ? <Notice role="alert">{t("loadFailed")}</Notice> : <ConsentChannels consent={consent} />}
    </section>
  );
}

/**
 * Turning a channel on shows the resort's consent wording and needs an explicit tick; turning it
 * off is one step from the same row. Each change is acknowledged in a polite status.
 */
export function ConsentChannels({ consent }: { consent: Consent }) {
  const t = useTranslations("Account");
  const set = useMutation(api.pos.guestAccount.setConsent);
  const withdrawAll = useMutation(api.pos.guestAccount.withdrawAll);
  const [asking, setAsking] = useState<ConsentChannel | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [agreeError, setAgreeError] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const anyOn = consent.channels.some((channel) => channel.granted === true);

  async function change(channel: ConsentChannel, label: string, granted: boolean) {
    setPending(channel);
    setStatus(null);
    try {
      await set({ channel, granted, wording: granted ? consent.wording.version : consent.withdrawal.version });
      setAsking(null);
      setStatus({ tone: "ok", text: t(granted ? "consentOn" : "consentOff", { channel: label }) });
    } catch {
      setStatus({ tone: "error", text: t("saveFailed") });
    } finally {
      setPending(null);
    }
  }

  async function stopAll() {
    setPending("all");
    setStatus(null);
    try {
      await withdrawAll({ wording: consent.withdrawal.version });
      setStatus({ tone: "ok", text: t("consentAllOff") });
    } catch {
      setStatus({ tone: "error", text: t("saveFailed") });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="grid gap-2" data-testid="consent-channels">
      <ul className="grid">
        {consent.channels.map((channel) => {
          const on = channel.granted === true;
          return (
            <li key={channel.channel} className="border-t border-border py-2.5 first:border-t-0">
              <div className="flex items-center justify-between gap-3">
                <span className="grid">
                  <b className="text-[15px] text-foreground">{channel.label}</b>
                  <span className="text-xs text-muted-foreground" data-testid={`consent-state-${channel.channel}`}>
                    {channel.granted === null ? t("consentNotAsked") : on ? t("consentGranted") : t("consentWithdrawn")}
                  </span>
                </span>
                {asking === channel.channel ? null : (
                  <Button
                    type="button"
                    variant={on ? "outline" : "primary"}
                    className="min-h-11"
                    disabled={pending !== null}
                    aria-label={t(on ? "turnOffFor" : "turnOnFor", { channel: channel.label })}
                    onClick={() => {
                      if (on) return void change(channel.channel, channel.label, false);
                      setAsking(channel.channel);
                      setAgreed(false);
                      setAgreeError(false);
                    }}
                  >
                    {on ? t("turnOff") : t("turnOn")}
                  </Button>
                )}
              </div>
              {asking === channel.channel ? (
                <form
                  className="mt-2 grid gap-2 rounded-lg border border-border p-3"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!agreed) return setAgreeError(true);
                    void change(channel.channel, channel.label, true);
                  }}
                >
                  <label className="flex items-start gap-2 text-sm text-foreground">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 shrink-0"
                      checked={agreed}
                      onChange={(event) => { setAgreed(event.target.checked); setAgreeError(false); }}
                      aria-invalid={agreeError || undefined}
                      aria-describedby={agreeError ? `agree-${channel.channel}` : undefined}
                    />
                    <span>{consent.wording.text}</span>
                  </label>
                  {agreeError ? <p id={`agree-${channel.channel}`} role="alert" className="text-sm text-destructive">{t("agreeRequired")}</p> : null}
                  <div className="flex gap-2">
                    <Button type="submit" className="min-h-11" disabled={pending !== null}>{t("confirmOn", { channel: channel.label })}</Button>
                    <Button type="button" variant="ghost" className="min-h-11" onClick={() => setAsking(null)}>{t("cancel")}</Button>
                  </div>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
      {status ? <p role={status.tone === "error" ? "alert" : "status"} className={status.tone === "error" ? "text-sm text-destructive" : "text-sm text-emerald-800 dark:text-emerald-300"}>{status.text}</p> : null}
      {anyOn ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" disabled={pending !== null} onClick={() => void stopAll()}>{t("withdrawAll")}</Button>
      ) : null}
      <p className="text-xs text-muted-foreground">{consent.withdrawal.text}</p>
      <p className="text-xs text-muted-foreground">{t("serviceMessagesNote")}</p>
    </div>
  );
}
