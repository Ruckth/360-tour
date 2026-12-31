import { Share2 } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import type { AppHref } from "@/platform/href";
import { cn } from "@/lib/utils";

/** The phone's own share sheet, else the link is copied and said so. */
export function ShareStayButton({ path, title, className }: { path: AppHref; title: string; className?: string }) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const [outcome, setOutcome] = useState<{ url: string; copied: boolean } | null>(null);

  async function share() {
    const url = new URL(localizeHref(path, locale), window.location.origin).href;
    setOutcome(null);
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        // The guest closed the sheet. Anything else falls back to copying.
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setOutcome({ url, copied: true });
    } catch {
      setOutcome({ url, copied: false });
    }
  }

  return (
    <div className={cn("flex min-w-0 flex-col items-end", className)}>
      <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => void share()}>
        <Share2 aria-hidden className="size-4" />{t("share")}
      </Button>
      <p role="status" className="max-w-full text-xs text-muted-foreground">
        {outcome ? outcome.copied ? t("linkCopied") : <span className="select-all break-all">{outcome.url}</span> : null}
      </p>
    </div>
  );
}
