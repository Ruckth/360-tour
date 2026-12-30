import { useState } from "react";
import { useTranslations } from "use-intl";

/** "Copy address", for guests where Settings has no Google Maps link to open. */
export function useCopyAddress(address: string) {
  const t = useTranslations("Nav");
  const [copied, setCopied] = useState(false);
  return {
    label: copied ? t("addressCopied") : t("copyAddress"),
    // The address is on screen too, so a refused clipboard loses nothing.
    copy: () => void navigator.clipboard.writeText(address).then(() => setCopied(true), () => {}),
  };
}
