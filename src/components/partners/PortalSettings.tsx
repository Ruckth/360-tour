import { Settings } from "lucide-react";
import { useTranslations } from "use-intl";
import { ItemList, ItemRow } from "@/components/account/AccountParts";

/** Affiliates PR3 stub. PR7 replaces this file with payout, tax, language and terms settings. */
export function PortalSettings() {
  const t = useTranslations("Partners.shell");
  return (
    <section aria-labelledby="partner-page-title">
      <h1 id="partner-page-title" className="mb-2 text-lg font-semibold">{t("nav.settings")}</h1>
      <ItemList>
        <ItemRow
          media={<Settings className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title={t("comingSoon")}
          detail={t("comingSoonDetail")}
        />
      </ItemList>
    </section>
  );
}
