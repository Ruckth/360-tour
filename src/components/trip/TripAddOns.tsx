import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useLocale, useTranslations } from "use-intl";
import { localizeHref } from "@/i18n/routing";

/**
 * One quiet way from the stay to the services, only while there is one to offer. It opens beside the trip, so
 * the trip is still there afterwards and its secret address goes into no link, storage or referrer.
 */
export function TripAddOns() {
  const t = useTranslations("Trip");
  const locale = useLocale();
  const services = useQuery(api.services.publicServices.list, { paginationOpts: { numItems: 1, cursor: null } });
  return services?.page.length ? (
    <a href={localizeHref("/services", locale)} target="_blank" rel="noopener noreferrer" data-testid="trip-add-ons"
      className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-foreground underline underline-offset-4">
      {t("addMassage")}
    </a>
  ) : null;
}
