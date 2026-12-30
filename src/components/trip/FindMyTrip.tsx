import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { Mail, MailCheck, MessageCircle } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { localizeHref } from "@/i18n/routing";
import { useResortContact } from "@/components/global/ResortContact";
import { useHydrated } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";

const SESSION_KEY = "find-my-trip:client";
const CLIENT_KEY = /^[A-Za-z0-9-]{16,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 32 random hex digits; `randomUUID` is missing in older browsers (Safari before 15.4). */
function randomKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A random key for this browser tab, so the server can limit tries per session; never the email. */
export function findTripClientKey(storage?: Pick<Storage, "getItem" | "setItem">): string {
  try {
    // Reading sessionStorage itself throws where site data is blocked.
    const store = storage ?? globalThis.sessionStorage;
    const stored = store?.getItem(SESSION_KEY);
    if (stored && CLIENT_KEY.test(stored)) return stored;
    const fresh = randomKey();
    store?.setItem(SESSION_KEY, fresh);
    return fresh;
  } catch {
    return randomKey();
  }
}

type Outcome = "idle" | "sending" | "sent" | "limited" | "error" | "off";

/**
 * Find my trip (shop plan W2a-2): type the email you booked with, get a fresh My trip link by email.
 * The answer is the same whether or not a booking uses that email. The address goes to the server in
 * the mutation body only: the form never submits on its own (no GET, so it never lands in a URL), and
 * stays disabled until the page is interactive.
 */
export function FindMyTrip() {
  const t = useTranslations("FindTrip");
  const status = useQuery(api.bookings.tripRecovery.status, {});
  const [outcome, setOutcome] = useState<Outcome>("idle");
  const available = status?.available === true && outcome !== "off";
  return (
    <div data-testid="find-trip" data-state={status === undefined ? "loading" : available ? outcome : "unavailable"}
      className="mx-auto w-full max-w-md px-4 pb-16 pt-24 sm:pt-28">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{t("eyebrow")}</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold text-foreground sm:text-4xl">{t("title")}</h1>
        {available || status === undefined ? <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("intro")}</p> : null}
      </header>
      {status === undefined ? <FindLoading />
        : !available ? <AskUs />
          : outcome === "sent" ? <Sent onReset={() => setOutcome("idle")} />
            : <FindForm outcome={outcome} setOutcome={setOutcome} />}
    </div>
  );
}

function FindForm({ outcome, setOutcome }: { outcome: Outcome; setOutcome: (outcome: Outcome) => void }) {
  const t = useTranslations("FindTrip");
  const locale = useLocale();
  const hydrated = useHydrated();
  const request = useMutation(api.bookings.tripRecovery.request);
  const id = useId();
  const client = useRef<string | null>(null);
  const [email, setEmail] = useState("");
  const [invalid, setInvalid] = useState(false);
  const sending = outcome === "sending";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const typed = email.trim();
    if (!EMAIL.test(typed) || typed.length > 254) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setOutcome("sending");
    try {
      client.current ??= findTripClientKey();
      const result = await request({ email: typed, locale, client: client.current });
      if (result.state === "invalid") {
        setInvalid(true);
        setOutcome("idle");
      } else {
        setOutcome(result.state);
      }
    } catch {
      setOutcome("error");
    }
  }

  const errorId = `${id}-error`;
  return (
    <form method="post" noValidate onSubmit={(event) => void submit(event)} data-testid="find-trip-form"
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <Label htmlFor={`${id}-email`}>{t("emailLabel")}</Label>
      <Input id={`${id}-email`} name="email" type="email" inputMode="email" autoComplete="email" required maxLength={254}
        className="mt-2" value={email} disabled={sending} onChange={(event) => setEmail(event.target.value)}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} />
      {invalid ? <p id={errorId} className="mt-2 text-sm text-destructive">{t("invalidEmail")}</p> : null}
      <Button type="submit" className="mt-4 min-h-11 w-full" disabled={!hydrated || sending}>
        {sending ? t("sending") : t("submit")}
      </Button>
      {outcome === "limited" || outcome === "error" ? (
        <p role="alert" className="mt-3 text-sm text-destructive">{t(outcome)}</p>
      ) : null}
      {/* Tries are counted per address, so someone else may have used them up: offer the resort instead. */}
      {outcome === "limited" ? <ContactButtons className="mt-3" /> : null}
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{t("note")}</p>
    </form>
  );
}

/** The one answer for every request: it never says whether a booking uses the email. */
function Sent({ onReset }: { onReset: () => void }) {
  const t = useTranslations("FindTrip");
  return (
    <section role="status" aria-live="polite" data-testid="find-trip-sent" className="mt-6 rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
      <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-gold/10">
        <MailCheck aria-hidden className="size-7 text-gold" />
      </span>
      <h2 className="mt-4 font-serif text-2xl font-semibold text-foreground">{t("sentTitle")}</h2>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("sentCopy")}</p>
      <Button type="button" variant="outline" className="mt-6 min-h-11 w-full" onClick={onReset}>{t("tryAnother")}</Button>
    </section>
  );
}

/** While the switch is off (or email is not set up): the ways to ask the resort instead. */
function AskUs() {
  const t = useTranslations("FindTrip");
  return (
    <section data-testid="find-trip-ask" className="mt-6 rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
      <h2 className="font-serif text-2xl font-semibold text-foreground">{t("askTitle")}</h2>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("askCopy")}</p>
      <ContactButtons className="mt-6" />
    </section>
  );
}

function ContactButtons({ className }: { className: string }) {
  const t = useTranslations("FindTrip");
  const locale = useLocale();
  const { email } = useResortContact();
  const mail = `mailto:${email}?subject=${encodeURIComponent(t("askSubject"))}`;
  return (
    <div data-testid="find-trip-contact" className={`grid gap-3 ${className}`}>
      <Button asChild className="min-h-11"><a href={mail}><Mail aria-hidden className="size-4" />{t("email")}</a></Button>
      <Button asChild variant="outline" className="min-h-11">
        <a href={localizeHref("/chat", locale)}><MessageCircle aria-hidden className="size-4" />{t("chat")}</a>
      </Button>
    </div>
  );
}

function FindLoading() {
  const t = useTranslations("FindTrip");
  return (
    <div role="status" aria-live="polite" className="mt-6">
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="h-40 w-full rounded-2xl" />
    </div>
  );
}
