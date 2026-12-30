import { Mail, MessageCircle, Phone } from "lucide-react";
import { useLocale } from "use-intl";
import { useResortContact } from "@/components/global/ResortContact";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { normalizeWhatsAppNumber } from "@/lib/contact-links";

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/** The words on the help buttons, from the caller's own messages. */
export type HelpWords = Record<"title" | "chat" | "whatsapp" | "line" | "email" | "call", string>;

/**
 * Chat, WhatsApp, LINE, email and call, for a guest who is stuck on a secret-link page. Every link opens
 * a new document, and none carries the page address (those pages send no referrer).
 */
export function ResortHelpLinks({ words, className, testId }: { words: (phone: string) => HelpWords; className?: string; testId: string }) {
  const locale = useLocale();
  const contact = useResortContact();
  const text = words(contact.phone);
  return (
    <section aria-label={text.title} data-testid={testId} className={className ?? "mt-6 rounded-2xl border border-border bg-card p-5"}>
      <h2 className="text-base font-semibold text-foreground">{text.title}</h2>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Button asChild variant="outline" className="min-h-11">
          <a href={localizeHref("/chat", locale)}><MessageCircle aria-hidden className="size-4" />{text.chat}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={`https://wa.me/${normalizeWhatsAppNumber(contact.whatsapp)}`} {...external}>{text.whatsapp}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={contact.lineUrl} {...external}>{text.line}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={`mailto:${contact.email}`}><Mail aria-hidden className="size-4" />{text.email}</a>
        </Button>
      </div>
      <a href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`} className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
        <Phone aria-hidden className="size-4" />{text.call}
      </a>
    </section>
  );
}
