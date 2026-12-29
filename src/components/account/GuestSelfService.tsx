import { api } from "convex/_generated/api";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  DELETION_WORDING_VERSION,
  DIETARY_MAX,
  MESSAGE_LANGUAGE_NAMES,
  MESSAGE_LANGUAGES,
  OCCASION_MAX,
  PILLOW_OPTIONS,
} from "convex/shared/guestProfileOptions";
import { resortTodayIso } from "convex/shared/time";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { errorCode } from "@/lib/account/account-format";
import { formatDate } from "@/shared/format";
import { resort } from "@/lib/data/resort-config";
import { useResortContact } from "@/components/global/ResortContact";
import { useLocale, useTranslations } from "use-intl";
import { fieldClass, LoadingBlock, Notice, SectionTitle } from "./AccountParts";

type Preferences = NonNullable<FunctionReturnType<typeof api.pos.guestProfileOptions.mine>>;
type Pillow = (typeof PILLOW_OPTIONS)[number];
type Language = (typeof MESSAGE_LANGUAGES)[number];

function fieldError(failure: unknown): string | undefined {
  const data = (failure as { data?: unknown } | null)?.data;
  return data && typeof data === "object" && "field" in data && typeof data.field === "string" ? data.field : undefined;
}

/**
 * First visit with a verified email that matches no guest record: the guest may create one after an
 * explicit agreement. Renders nothing for any other state; the server re-checks eligibility.
 */
export function GuestEnrollment() {
  const t = useTranslations("AccountSelfService");
  const status = useQuery(api.pos.guestEnrollment.status, {});
  const enroll = useMutation(api.pos.guestEnrollment.enroll);
  const id = useId();
  const [name, setName] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  if (status?.status !== "eligible") return null;
  const draft = name ?? status.suggestedName;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status?.status !== "eligible") return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed.length > 120) return setError(t("enroll.nameInvalid"));
    if (!agreed) return setError(t("agreeRequired"));
    setPending(true);
    setError("");
    try {
      const result = await enroll({ name: trimmed, agreement: status.wording });
      // `linked`: the account query updates and the gate opens. Otherwise the gate's reason explains.
      if (result.status !== "linked") setError(t("enroll.failed"));
    } catch (failure) {
      const code = errorCode(failure);
      setError(code === "WORDING_CHANGED" ? t("wordingChanged") : code === "INVALID_NAME" ? t("enroll.nameInvalid") : t("enroll.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-3 rounded-xl border border-border p-4" data-testid="account-enroll">
      <h2 className="text-lg font-semibold text-foreground">{t("enroll.title")}</h2>
      <p className="text-sm leading-relaxed text-foreground">{t("enroll.body", { email: status.email })}</p>
      <label htmlFor={`${id}-name`} className="text-sm font-semibold text-foreground">{t("enroll.nameLabel")}</label>
      <input id={`${id}-name`} className={fieldClass} value={draft} maxLength={120} autoComplete="name" onChange={(event) => setName(event.target.value)} />
      <label className="flex items-start gap-3 text-sm leading-relaxed text-foreground">
        <input type="checkbox" className="mt-1 size-5 shrink-0" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
        <span>{t("enroll.agreement", { resortName: resort.name })}</span>
      </label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" className="min-h-11 justify-self-start" disabled={pending}>{pending ? t("enroll.submitting") : t("enroll.submit")}</Button>
    </form>
  );
}

/** What the guest asks the resort to prepare. The front desk sees it on the guest's profile. */
export function StayPreferencesSection() {
  const t = useTranslations("AccountSelfService");
  const preferences = useQuery(api.pos.guestProfileOptions.mine, {});
  return (
    <section aria-labelledby="st-preferences" className="grid content-start gap-3">
      <SectionTitle id="st-preferences">{t("prefs.title")}</SectionTitle>
      <p className="text-sm text-muted-foreground">{t("prefs.intro")}</p>
      {preferences === undefined ? <LoadingBlock label={t("prefs.title")} /> : preferences === null ? null : (
        <PreferencesForm preferences={preferences} />
      )}
    </section>
  );
}

function PreferencesForm({ preferences }: { preferences: Preferences }) {
  const t = useTranslations("AccountSelfService");
  const save = useMutation(api.pos.guestProfileOptions.save);
  const id = useId();
  type Fields = { dietary: string; pillow: Pillow | ""; occasion: string; language: Language | "" };
  const [draft, setDraft] = useState<{ revision: number; fields: Partial<Fields> } | null>(null);
  const dietary = draft?.fields.dietary ?? preferences.dietary ?? "";
  const pillow = draft?.fields.pillow ?? preferences.pillow ?? "";
  const occasion = draft?.fields.occasion ?? preferences.occasion ?? "";
  const language = draft?.fields.language ?? preferences.messageLanguage ?? "";

  function edit<K extends keyof Fields>(field: K, value: Fields[K]) {
    setDraft(current => ({ revision: current?.revision ?? preferences.revision, fields: { ...current?.fields, [field]: value } }));
  }

  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dietary.trim().length > DIETARY_MAX) return setError({ field: "dietary", text: t("prefs.tooLong", { max: DIETARY_MAX }) });
    if (occasion.trim().length > OCCASION_MAX) return setError({ field: "occasion", text: t("prefs.tooLong", { max: OCCASION_MAX }) });
    if (draft && draft.revision !== preferences.revision) {
      setDraft({ ...draft, revision: preferences.revision });
      setError({ text: t("prefs.stale") });
      return;
    }
    setPending(true);
    setError(null);
    setStatus("");
    try {
      const result = await save({
        dietary: dietary.trim() || null, pillow: pillow || null, occasion: occasion.trim() || null, messageLanguage: language || null,
        expectedRevision: draft?.revision ?? preferences.revision,
      });
      setDraft(null);
      setStatus(result.changed ? t("prefs.saved") : t("prefs.unchanged"));
    } catch (failure) {
      const code = errorCode(failure);
      const field = fieldError(failure);
      setError(code === "STALE" ? { text: t("prefs.stale") }
        : code === "INVALID_PREFERENCE" ? { field, text: t("prefs.invalidText") }
          : { text: t("saveFailed") });
    } finally {
      setPending(false);
    }
  }

  const invalid = (field: string) => (error?.field === field ? true : undefined);
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-3" data-testid="preferences-form">
      <div className="grid gap-1">
        <label htmlFor={`${id}-diet`} className="text-sm font-semibold text-foreground">{t("prefs.dietary")}</label>
        <input id={`${id}-diet`} className={fieldClass} value={dietary} disabled={pending} maxLength={DIETARY_MAX} aria-invalid={invalid("dietary")} aria-describedby={`${id}-diet-hint`} onChange={(event) => edit("dietary", event.target.value)} />
        <span id={`${id}-diet-hint`} className="text-xs text-muted-foreground">{t("prefs.dietaryHint", { max: DIETARY_MAX })}</span>
      </div>
      <div className="grid gap-1">
        <span id={`${id}-pillow`} className="text-sm font-semibold text-foreground">{t("prefs.pillow")}</span>
        <SelectField
          aria-labelledby={`${id}-pillow`}
          data-testid="prefs-pillow"
          className="min-h-11"
          value={pillow} disabled={pending}
          onValueChange={(value) => edit("pillow", value as Pillow | "")}
          options={[{ value: "", label: t("prefs.noPreference") }, ...PILLOW_OPTIONS.map((option) => ({ value: option, label: t(`prefs.pillows.${option}`) }))]}
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor={`${id}-occasion`} className="text-sm font-semibold text-foreground">{t("prefs.occasion")}</label>
        <input id={`${id}-occasion`} className={fieldClass} value={occasion} disabled={pending} maxLength={OCCASION_MAX} aria-invalid={invalid("occasion")} aria-describedby={`${id}-occasion-hint`} onChange={(event) => edit("occasion", event.target.value)} />
        <span id={`${id}-occasion-hint`} className="text-xs text-muted-foreground">{t("prefs.occasionHint", { max: OCCASION_MAX })}</span>
      </div>
      <div className="grid gap-1">
        <span id={`${id}-lang`} className="text-sm font-semibold text-foreground">{t("prefs.language")}</span>
        <SelectField
          aria-labelledby={`${id}-lang`}
          data-testid="prefs-language"
          className="min-h-11"
          value={language} disabled={pending}
          onValueChange={(value) => edit("language", value as Language | "")}
          options={[{ value: "", label: t("prefs.noPreference") }, ...MESSAGE_LANGUAGES.map((code) => ({ value: code, label: MESSAGE_LANGUAGE_NAMES[code] }))]}
        />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error.text}</p> : null}
      <p role="status" className="text-sm text-emerald-800 empty:hidden dark:text-emerald-300">{status}</p>
      <Button type="submit" className="min-h-11 justify-self-start" disabled={pending}>{pending ? t("saving") : t("prefs.save")}</Button>
    </form>
  );
}

/** A complete download of the account's own data, and a deletion request the resort answers. */
export function YourDataSection() {
  const t = useTranslations("AccountSelfService");
  const { email: contactEmail } = useResortContact();
  return (
    <section aria-labelledby="st-data" className="grid max-w-xl content-start gap-4">
      <SectionTitle id="st-data">{t("data.title")}</SectionTitle>
      <DataDownload />
      <DeletionRequest />
      <p className="text-sm text-foreground">
        {t("data.questions")}{" "}
        <a className="font-semibold text-primary hover:underline" href={`mailto:${contactEmail}`}>{contactEmail}</a>
      </p>
    </section>
  );
}

/** Pages every export part until the server says it is done, so the file is never silently capped. */
const MAX_PAGES = 1000;

function DataDownload() {
  const t = useTranslations("AccountSelfService");
  const convex = useConvex();
  const [state, setState] = useState<"idle" | "working" | "done" | "partial" | "failed">("idle");
  const [held, setHeld] = useState<NonNullable<NonNullable<FunctionReturnType<typeof api.pos.guestPrivacy.exportSummary>>["held"]>>([]);

  async function download() {
    setState("working");
    try {
      const summary = await convex.query(api.pos.guestPrivacy.exportSummary, {});
      if (!summary) throw new Error("not linked");
      const parts: Record<string, unknown[]> = {};
      for (const part of summary.parts) {
        const rows: unknown[] = [];
        let next: { owner: number; cursor: string | null } | null = { owner: 0, cursor: null };
        for (let page = 0; next; page += 1) {
          if (page >= MAX_PAGES) throw new Error("export too long");
          const result: FunctionReturnType<typeof api.pos.guestPrivacy.exportPage> = await convex.query(api.pos.guestPrivacy.exportPage, { part, ...next });
          if (!result) throw new Error("not linked");
          rows.push(...result[part]);
          next = result.next;
        }
        parts[part] = rows;
      }
      const file = { ...summary, amounts: "Money is in minor units (1/100 of the currency) with its own currency.", ...parts };
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
      const link = Object.assign(document.createElement("a"), { href: url, download: `${resort.name.replace(/\W+/g, "-").toLowerCase()}-account-${resortTodayIso()}.json` });
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setHeld(summary.held ?? []);
      setState(summary.complete ? "done" : "partial");
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="grid gap-2">
      <p className="text-sm text-foreground">{t("data.downloadIntro")}</p>
      <Button type="button" variant="outline" className="min-h-11 justify-self-start" disabled={state === "working"} onClick={() => void download()}>
        {state === "working" ? t("data.downloading") : t("data.download")}
      </Button>
      <p role="status" className="text-sm text-foreground empty:hidden">
        {state === "done" ? t("data.downloaded") : state === "partial" ? t("data.downloadPartial") : ""}
      </p>
      {held.length ? (
        <div className="grid gap-1 text-sm text-foreground" data-testid="held-records">
          <p>{t("data.heldIntro")}</p>
          <ul className="list-disc pl-5">
            {held.map((row) => <li key={row.category}>{t(`data.held.${row.category}`)}{row.count === undefined ? "" : ` · ${row.count}${row.more ? "+" : ""}`}</li>)}
          </ul>
        </div>
      ) : null}
      {state === "failed" ? <Notice tone="warn" role="alert">{t("data.downloadFailed")}</Notice> : null}
    </div>
  );
}

function DeletionRequest() {
  const t = useTranslations("AccountSelfService");
  const locale = useLocale();
  const request = useQuery(api.pos.guestPrivacy.deletionRequest, {});
  const send = useMutation(api.pos.guestPrivacy.requestDeletion);
  const [open, setOpen] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  if (request === undefined) return <LoadingBlock lines={2} label={t("data.deleteTitle")} />;
  if (request?.status === "received") {
    return (
      <Notice role="status">
        {t("data.deleteReceived", { date: formatDate(request.requestedAt, { locale }), respondBy: formatDate(request.respondBy, { locale }) })}
      </Notice>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agreed) return setError(t("agreeRequired"));
    setPending(true);
    setError("");
    try {
      await send({ confirmation: DELETION_WORDING_VERSION });
      setOpen(false);
    } catch (failure) {
      setError(errorCode(failure) === "WORDING_CHANGED" ? t("wordingChanged") : t("data.deleteFailed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-2" data-testid="deletion-request">
      <h3 className="text-sm font-semibold text-foreground">{t("data.deleteTitle")}</h3>
      {request?.status === "handled" ? (
        <p className="text-sm text-muted-foreground">{t("data.deleteHandled", { date: formatDate(request.handledAt ?? request.requestedAt, { locale }) })}</p>
      ) : null}
      <p className="text-sm text-foreground">{t("data.deleteIntro")}</p>
      {open ? (
        <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-3 rounded-lg border border-border p-3">
          <label className="flex items-start gap-3 text-sm leading-relaxed text-foreground">
            <input type="checkbox" className="mt-1 size-5 shrink-0" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
            <span>{t("data.deleteConfirm", { resortName: resort.name })}</span>
          </label>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="destructive" className="min-h-11" disabled={pending}>{pending ? t("data.deleteSending") : t("data.deleteSend")}</Button>
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => { setOpen(false); setAgreed(false); setError(""); }}>{t("data.deleteKeep")}</Button>
          </div>
        </form>
      ) : (
        <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => setOpen(true)}>{t("data.deleteStart")}</Button>
      )}
    </div>
  );
}
