import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { Spinner } from "@/components/ui/spinner";
import { rememberPartnerInvite } from "./partner-locale";

/**
 * The invite link's page, a secret-link page (private, noindex, no referrer). It keeps
 * the token in this tab and moves on to the portal with a new document, so the token never reaches
 * Clerk's sign-in or stays in the address bar. After sign-in the portal asks the partner to confirm
 * which sign-in it links before it claims the token.
 */
export function PartnerJoin({ token }: { token: string }) {
  const t = useTranslations("Partners.join");
  useEffect(() => {
    rememberPartnerInvite(token);
    window.location.replace("/partners");
  }, [token]);
  return (
    <main className="mx-auto grid min-h-dvh max-w-sm content-center justify-items-center gap-3 px-4 text-center" role="status">
      <Spinner className="size-6 text-gold motion-reduce:animate-none" aria-hidden />
      <h1 className="text-lg font-semibold">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("body")}</p>
      <a href="/partners" className="text-sm font-medium text-primary hover:underline">{t("continue")}</a>
    </main>
  );
}
