import { Wallet } from "lucide-react";
import { useTranslations } from "use-intl";
import { ItemList, ItemRow } from "@/components/account/AccountParts";

/** Affiliates PR3 stub. PR6 replaces this file with the partner's payouts and statements. */
export function PortalPayouts() {
  const t = useTranslations("Partners.shell");
  return (
    <section aria-labelledby="partner-page-title">
      <h1 id="partner-page-title" className="mb-2 text-lg font-semibold">{t("nav.payouts")}</h1>
      <ItemList>
        <ItemRow
          media={<Wallet className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title={t("comingSoon")}
          detail={t("comingSoonDetail")}
        />
      </ItemList>
    </section>
  );
}
