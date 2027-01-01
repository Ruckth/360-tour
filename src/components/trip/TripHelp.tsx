import { Mail, MessageCircle, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useResortContact } from "@/components/global/ResortContact";
import { localizeHref } from "@/i18n/routing";
import { buildEmailHref, buildWhatsAppHref, normalizeWhatsAppNumber } from "@/lib/contact-links";
import { useLocale, useTranslations } from "use-intl";
import type { TripStay } from "./TripPage";

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * Help on My trip: the ways to reach the resort, and the stay's own cancellation terms word for word
 * (the version the guest booked under; never today's Settings shown as theirs). Every link opens a new
 * document, and none carries the page address (the secret page sends no referrer).
 */
export function TripHelp({ terms, reference, stage }: { terms?: TripStay["terms"]; reference?: string | null; stage?: TripStay["stage"] }) {
  const t = useTranslations("Trip");
  const locale = useLocale();
  const contact = useResortContact();
  const phone = contact.phone.replace(/[^\d+]/g, "");
  // Messages open saying which booking they are about: the reference, nothing about the guest.
  const about = reference ? t("aboutBooking", { reference }) : "";
  const whatsApp = (words = "") => about ? buildWhatsAppHref(contact.whatsapp, about + words) : `https://wa.me/${normalizeWhatsAppNumber(contact.whatsapp)}`;
  const asks = stage === "before" ? ["changeDates", "askCancel"] as const : stage === "during" ? ["changeDates"] as const : [];
  return (
    <section aria-labelledby="trip-help" data-testid="trip-help" className="mt-6 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <h2 id="trip-help" className="text-lg font-semibold text-foreground">{t("helpTitle")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("helpCopy")}</p>
      <div className="-mx-3 mt-2 grid grid-cols-2 sm:grid-cols-4">
        <Button asChild variant="ghost" className="min-h-11 justify-start px-3">
          <a href={localizeHref("/chat", locale)}><MessageCircle aria-hidden className="size-4" />{t("chat")}</a>
        </Button>
        <Button asChild variant="ghost" className="min-h-11 justify-start px-3">
          <a href={whatsApp()} {...external}>{t("whatsapp")}</a>
        </Button>
        <Button asChild variant="ghost" className="min-h-11 justify-start px-3">
          <a href={contact.lineUrl} {...external}>{t("line")}</a>
        </Button>
        <Button asChild variant="ghost" className="min-h-11 justify-start px-3">
          <a href={about ? buildEmailHref(contact.email, about, about.trim()) : `mailto:${contact.email}`}><Mail aria-hidden className="size-4" />{t("email")}</a>
        </Button>
      </div>
      <a href={`tel:${phone}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
        <Phone aria-hidden className="size-4" />{t("call", { phone: contact.phone })}
      </a>
      {about && asks.length ? (
        <div className="mt-1">
          <p className="flex flex-wrap gap-x-6">
            {asks.map((ask) => (
              <a key={ask} href={whatsApp(t(`${ask}Message`))} {...external} className="inline-flex min-h-11 items-center text-sm font-medium text-foreground underline underline-offset-4">{t(ask)}</a>
            ))}
          </p>
          <p className="text-xs text-muted-foreground">{t("staffDecide")}</p>
        </div>
      ) : null}
      {terms ? (
        <div data-testid="trip-terms" className="mt-4 border-t border-border pt-4 text-sm">
          <h3 className="font-semibold text-foreground">{t("termsTitle")}</h3>
          <p className="mt-1 whitespace-pre-line leading-relaxed text-muted-foreground">
            {!terms.saved ? t("termsUnknown") : terms.cancellationText ?? t("termsNone")}
          </p>
        </div>
      ) : null}
    </section>
  );
}
