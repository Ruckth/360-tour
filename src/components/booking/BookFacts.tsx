import { hasOwnCancellationPolicy } from "convex/shared/siteSettings";
import { useHydrated } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { useInitialContactFacts, useResortContact } from "@/components/global/ResortContact";
import { formatPayMethodList, orderedPublicPayMethods } from "@/lib/booking/pay-methods";
import { localizeHref } from "@/i18n/routing";
import { useGuestSwitches } from "@/lib/booking/guest-switches";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";
import { normalizeWhatsAppNumber } from "@/lib/contact-links";
import { cn } from "@/lib/utils";

/** A rule this short is shown in full under Book; a longer one is a link to it on the Terms. */
const SHORT_RULE = 90;
const LINK = "inline-flex min-h-11 items-center px-1 font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The line under Book: the cancellation rule, the ways to pay that are switched on, and how to ask.
 * Says only what is filled in: the example cancellation text from the code is not the resort's rule.
 */
export function BookFacts({ className }: { className?: string }) {
  const t = useTranslations("GuestPolicy");
  const locale = useLocale();
  const contact = useResortContact();
  const initial = useInitialContactFacts();
  const facts = useGuestFacts();
  const switches = useGuestSwitches();
  const hydrated = useHydrated();
  const rule = (facts ? facts.policy.cancellationText : initial?.cancellationText)?.trim() ?? "";
  const methods = orderedPublicPayMethods((hydrated ? switches?.paymentMethods : undefined) ?? initial?.paymentMethods ?? [], locale);

  return (
    <p data-testid="book-facts" className={cn("flex flex-wrap items-center justify-center gap-x-3 text-center text-xs text-muted-foreground", className)}>
      {!hasOwnCancellationPolicy(rule) ? null : rule.length <= SHORT_RULE ? <span>{rule}</span> : (
        <a href={localizeHref("/terms#cancellation", locale)} className={LINK}>{t("terms.cancellationTitle")}</a>
      )}
      {methods.length ? <span>{t("payBy", { methods: formatPayMethodList(methods.map((method) => t(`payWith.${method}`)), locale) })}</span> : null}
      <a href={`https://wa.me/${normalizeWhatsAppNumber(contact.whatsapp)}`} target="_blank" rel="noopener noreferrer" className={LINK}>WhatsApp</a>
      <a href={contact.lineUrl} target="_blank" rel="noopener noreferrer" className={LINK}>LINE</a>
    </p>
  );
}
