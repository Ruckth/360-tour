import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { consentWords, HEALTH_CONSENT_VERSION } from "convex/shared/healthConsent";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { localeLabels, locales, type Locale } from "@/i18n/routing";
import { loadHealthMessages, type HealthMessages } from "@/lib/health-messages";
import { refusalData } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { errorText } from "./ui/error-text";
import { useUploadCustomerFile } from "../files/upload";
import { lockedWhile } from "../locked";
import { useOperationKey } from "../use-operation-key";
import SignaturePad, { type SignatureHandle } from "../forms/SignaturePad";
import { PICK } from "../look";

type How = "said_in_person" | "signed" | "written_form";
const HOW: Record<How, string> = { said_in_person: "said in person", signed: "signed", written_form: "signed on paper" };

type HealthStatus = FunctionReturnType<typeof api.visits.health.status>;

/** Where the customer stands, asking them, and taking an agreement back. */
export default function ConsentPanel({ customerId, status, permissions }: { customerId: Id<"customers">; status: HealthStatus; permissions: readonly CustomerPermission[] }) {
  const save = useMutation(api.visits.health.consent);
  const confirm = useConfirm();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const add = permissions.includes("healthAdd");
  const agreed = status.consent?.state === "agreed";

  async function withdraw() {
    const yes = await confirm({
      title: "Stop keeping health records?",
      description: "Do this when the customer says so. Health records stop showing at once and links to their results stop working.",
      confirmLabel: "Withdraw agreement", destructive: true,
    });
    if (!yes) return;
    setBusy(true);
    setError("");
    try {
      await save({ customerId, state: "withdrawn", wordingVersion: status.consent?.wordingVersion ?? HEALTH_CONSENT_VERSION, language: "en", how: "said_in_person", operationKey: crypto.randomUUID() });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 text-sm">
      <p>
        {!status.on ? "Health records are switched off, so nothing can be added or shown."
          : agreed ? `Agreed to keep health records (${HOW[status.consent!.how]}), recorded by ${status.consent!.by}.`
          : status.consent ? "The customer withdrew their agreement to keep health records."
          : "Ask the customer before keeping any health record."}
      </p>
      {agreed && status.consent!.shown ? (
        <details>
          <summary className="cursor-pointer py-2 font-medium">What they were shown ({localeLabels[status.consent!.language]})</summary>
          <Words lang={status.consent!.language} words={status.consent!.shown} />
        </details>
      ) : null}
      {add ? (
        <div className="flex flex-wrap gap-2">
          {status.on && !agreed ? <Button size="sm" onClick={() => setAsking(true)}>Ask the customer</Button> : null}
          {agreed ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void withdraw()}>Withdraw agreement</Button> : null}
        </div>
      ) : status.on && !agreed ? <p className="text-muted-foreground">Someone who adds health results records it.</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      {asking ? <AskSheet customerId={customerId} preferred={status.language} standing={status.consent?.id ?? null} canSign={permissions.includes("forms")} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}

/** The agreement itself: what the customer reads, and what is kept of it. */
function Words({ lang, words }: { lang: Locale; words: ReturnType<typeof consentWords> }) {
  return (
    <article lang={lang} className="grid gap-3 text-base leading-relaxed">
      <h3 className="text-lg font-semibold">{words.title}</h3>
      {words.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      <p className="font-semibold">{words.agree}</p>
    </article>
  );
}

/** The wording in the customer's language, with the ways to agree. */
export function AskSheet({ customerId, preferred, standing, canSign, onClose }: {
  customerId: Id<"customers">;
  /** The consent on record now, null for none. */
  standing: Id<"healthConsents"> | null;
  /** The customer's recorded message language, chosen already. */
  preferred: Locale | null;
  /** A signature is kept as a file, which needs `forms`. */
  canSign: boolean;
  onClose: () => void;
}) {
  const save = useMutation(api.visits.health.consent);
  // Nobody is assumed to read English: without a recorded language, the wording shows once one is chosen.
  const [language, setLanguage] = useState<Locale | "">(preferred ?? "");
  const [loaded, setLoaded] = useState<{ language: Locale; text: HealthMessages["HealthConsent"] } | null>(null);
  const [signing, setSigning] = useState(false);
  const [ink, setInk] = useState(false);
  const upload = useUploadCustomerFile();
  const pad = useRef<SignatureHandle>(null);
  /** The picture of what is on the pad now, sent once however often Save is tried. */
  const drawn = useRef<{ png: Blob; fileId?: Id<"customerFiles"> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Signed and not saved. While it saves nothing is asked: the sheet stays, and closes once it is kept.
  const { confirmDiscard } = useUnsavedGuard(ink && !busy);
  const key = useOperationKey();
  /** What was on record when the customer was asked. Anything newer is refused, and then they are asked about that. */
  const [seen, setSeen] = useState(standing);
  const latest = useRef(standing);
  /** Refused before this page heard of the change: what comes next is what the customer is asked about. */
  const behind = useRef(false);
  useEffect(() => {
    latest.current = standing;
    if (behind.current) setSeen(standing);
    behind.current = false;
  }, [standing]);
  const languageLabel = useId();
  useEffect(() => {
    if (!language) return;
    let current = true;
    loadHealthMessages(language).then((messages) => current && setLoaded({ language, text: messages.HealthConsent }), () => current && setError("Couldn’t load the wording. Close and try again."));
    return () => { current = false; };
  }, [language]);
  const text = language && loaded?.language === language ? loaded.text : null;

  /** A new, empty pad: neither what is on it nor its uploaded picture is ever sent after this. */
  const [pads, setPads] = useState(0);
  function clearSignature() {
    setPads((count) => count + 1);
    setInk(false);
    drawn.current = null;
  }

  /** What was signed was signed under the words then shown: another language starts the pad again. */
  function choose(value: Locale) {
    if (value === language) return;
    setLanguage(value);
    setError("");
    setSigning(false);
    clearSignature();
  }

  async function agree(how: How) {
    if (!language) return;
    setBusy(true);
    setError("");
    try {
      if (how === "signed" && !drawn.current) {
        const png = await pad.current?.toPng();
        if (!png) {
          clearSignature();
          setError("Sign again, then save.");
          return;
        }
        drawn.current = { png };
      }
      const picture = how === "signed" ? drawn.current! : null;
      if (picture) picture.fileId ??= await upload({ customerId, source: picture.png, purpose: { kind: "signature", area: "health" } });
      await save({ customerId, state: "agreed", wordingVersion: HEALTH_CONSENT_VERSION, language, how, seen, operationKey: key([language, how, picture?.fileId]), ...(picture ? { signatureFileId: picture.fileId } : {}) });
      onClose();
    } catch (failure) {
      const code = refusalData(failure)?.code;
      // Signed before what changed: the customer is asked again, and signs again.
      if (code === "invalid_signature" || code === "consent_changed") clearSignature();
      if (code === "consent_changed") {
        behind.current = latest.current === seen;
        setSeen(latest.current);
      }
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open onOpenChange={async (open) => { if (!open && !busy && await confirmDiscard()) onClose(); }}>
      <SheetContent side="right" className="w-full max-w-lg" header={<SheetHeader><SheetTitle>Agreement to keep health records</SheetTitle></SheetHeader>}>
        <div role="group" aria-labelledby={languageLabel} className="grid gap-1.5">
          <p id={languageLabel} className="text-sm font-medium">Customer’s language</p>
          <div className="flex flex-wrap gap-2">
            {locales.map((value) => <Button key={value} type="button" lang={value} variant="ghost" aria-pressed={value === language} disabled={busy} className={cn(PICK, "min-h-11 min-w-11")} onClick={() => choose(value)}>{localeLabels[value]}</Button>)}
          </div>
        </div>
        {text ? (
          <Words lang={language as Locale} words={consentWords(text)} />
        ) : <p role="status" className="text-sm text-muted-foreground">{language ? "Loading the wording…" : "Choose the customer’s language to show the wording."}</p>}
        {signing && text ? (
          <div {...lockedWhile(busy)} className="grid gap-2">
            <p className="text-sm font-medium">{text.signature}</p>
            <SignaturePad key={pads} ref={pad} label={text.signature} hint={text.signHere} clearLabel={text.clear} invalid={false} onInk={(value) => { drawn.current = null; setInk(value); }} />
          </div>
        ) : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          {signing ? (
            <>
              <Button disabled={busy || !text || !ink} onClick={() => void agree("signed")}>Save signature</Button>
              <Button variant="ghost" disabled={busy} onClick={() => { setSigning(false); clearSignature(); }}>Back</Button>
            </>
          ) : (
            <>
              <Button disabled={busy || !text} onClick={() => void agree("said_in_person")}>Customer agreed in person</Button>
              {canSign ? <Button variant="ghost" disabled={!text || busy} onClick={() => setSigning(true)}>Sign here</Button> : null}
              <Button variant="ghost" disabled={!text || busy} onClick={() => void agree("written_form")}>Signed on paper</Button>
            </>
          )}
        </div>
        <p className="text-xs text-muted-foreground">If they say no, close this. Nothing is kept.</p>
      </SheetContent>
    </Sheet>
  );
}
