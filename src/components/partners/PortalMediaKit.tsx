import { Images } from "lucide-react";
import { useTranslations } from "use-intl";
import { ItemList, ItemRow } from "@/components/account/AccountParts";

/** Affiliates PR3 stub. PR7 replaces this file with the creator's media kit. */
export function PortalMediaKit() {
  const t = useTranslations("Partners.shell");
  return (
    <section aria-labelledby="partner-page-title">
      <h1 id="partner-page-title" className="mb-2 text-lg font-semibold">{t("mediaKit")}</h1>
      <ItemList>
        <ItemRow
          media={<Images className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title={t("comingSoon")}
          detail={t("comingSoonDetail")}
        />
      </ItemList>
    </section>
  );
}
