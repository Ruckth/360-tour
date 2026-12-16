import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { Images, QrCode } from "lucide-react";
import { useTranslations } from "use-intl";
import { ItemList, ItemRow } from "@/components/account/AccountParts";

/** Affiliates PR3 stub. PR7 replaces this file with the partner's QR and links; creators also get the media kit. */
export function PortalHome() {
  const t = useTranslations("Partners.shell");
  const me = useQuery(api.marketing.partnerProfiles.me, {});
  return (
    <section aria-labelledby="partner-page-title">
      <h1 id="partner-page-title" className="mb-2 text-lg font-semibold">{t("nav.home")}</h1>
      <ItemList>
        <ItemRow
          media={<QrCode className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          title={t("comingSoon")}
          detail={t("comingSoonDetail")}
        />
        {me?.partnerType === "creator" ? (
          <ItemRow
            href="/partners/media-kit"
            media={<Images className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            title={t("mediaKit")}
            detail={t("mediaKitDetail")}
          />
        ) : null}
      </ItemList>
    </section>
  );
}
