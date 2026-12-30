import { api } from "convex/_generated/api";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { PortalFilter } from "convex/shared/partnerPortal";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { ItemList, ItemRow, LoadingBlock, SectionTitle } from "@/components/account/AccountParts";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { CUSTOMERS_PAGE as PAGE, FIRST_FILTER } from "./ask-portal";
import { baht, useServiceText, useShortDate, useStageLabel } from "./portal-format";

const FILTERS: readonly PortalFilter[] = ["all", "waiting", "payable", "paid"];

/**
 * The partner's customers, newest first, as the server masked them: a
 * first letter (or first name), the date and the guest's spend only when the resort shows them.
 */
export function PortalCustomers() {
  const t = useTranslations("Partners.customers");
  const [filter, setFilter] = useState<PortalFilter>(FIRST_FILTER);
  const { results, status, loadMore } = usePaginatedQuery(api.marketing.portal.customers, { filter }, { initialNumItems: PAGE });
  const serviceText = useServiceText();
  const stageLabel = useStageLabel();
  const date = useShortDate();
  const privacy = useQuery(api.marketing.portal.terms, {});

  return (
    <section aria-labelledby="partner-page-title" className="grid gap-3">
      <SectionTitle id="partner-page-title" as="h2">{t("title")}</SectionTitle>
      <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label={t("filterLabel")} value={filter} onValueChange={setFilter}>
        {FILTERS.map((option) => <ToggleGroupItem key={option} value={option}>{t(`filters.${option}`)}</ToggleGroupItem>)}
      </ToggleGroup>
      {status === "LoadingFirstPage" ? <LoadingBlock label={t("title")} /> : results.length ? (
        <ItemList label={t("title")}>
          {results.map((row, index) => {
            const stage = stageLabel(row.stage, row.service, row.holdUntil);
            const detail = [row.guest ?? t("guest"), row.date ? date(row.date) : null, row.guestAmount !== null ? t("spent", { amount: baht(row.guestAmount) }) : null]
              .filter(Boolean).join(" · ");
            return (
              <ItemRow
                key={row.id}
                testId="partner-customer-row"
                className={cn(index === 0 && row.stage === "booked" && "bg-gold-light/15")}
                title={serviceText(row.service)}
                detail={(
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{detail}</span>
                    <StatusBadge tone={stage.tone} label={stage.label} />
                  </span>
                )}
                value={row.stage === "reversed" || row.stage === "none" ? baht(row.commission) : `+${baht(row.commission)}`}
              />
            );
          })}
        </ItemList>
      ) : status === "Exhausted" ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          {filter === "all" ? t("empty") : t("emptyFilter")}
        </p>
      ) : (
        // The server filters each page, so an empty page isn't the end: more may match further back.
        <p className="text-center text-sm text-muted-foreground" data-testid="partner-customers-more">{t("lookFurther")}</p>
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button size="sm" variant="outline" className="justify-self-center" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>
          {t("loadMore")}
        </Button>
      ) : null}
      {privacy ? (
        <p className="text-center text-[11.5px] text-muted-foreground" data-testid="partner-customers-footer">
          {privacy.guestName === "masked" ? t("footerMasked") : t("footerFirst")} · {t("footerHold", { days: privacy.holdDays })}
        </p>
      ) : null}
    </section>
  );
}
