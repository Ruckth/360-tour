import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { slugFromName } from "convex/shared/linkSlugs";
import { useEffect, useId, useMemo, useState } from "react";
import { ExpandableContent } from "@/components/ui/expandable";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { CampaignField, Field, PickerSelect, PillChoice, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

type Opens = "booking" | "villa" | "spa";
const OPENS: readonly { value: Opens; key: string }[] = [
  { value: "booking", key: "bookingPage" },
  { value: "villa", key: "villaPage" },
  { value: "spa", key: "spaMenu" },
];
const MAX_NAME = 120;

/**
 * Make a tracking link: its name (the short link is made from it), the campaign, where it opens (the booking page, a
 * villa page or the spa menu) and an optional coupon to suggest. A villa not on the website yet is marked: its link is
 * saved as a draft. The card shows the final short link, numbered when the name's is taken.
 */
export function TrackingLinkForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const withOptional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [name, setName] = useState(stringArg(start, "name"));
  const [campaignId, setCampaignId] = useState(stringArg(start, "campaign_id"));
  const [opens, setOpens] = useState<Opens>(OPENS.find(({ value }) => value === start.opens)?.value ?? "booking");
  const [villaSlug, setVillaSlug] = useState(stringArg(start, "villa_slug"));
  const [couponId, setCouponId] = useState(stringArg(start, "coupon_id"));
  const ids = { name: useId(), campaign: useId(), opens: useId(), villa: useId(), coupon: useId() };
  const villas = useQuery(api.marketing.queries.catalog, {});
  const coupons = useQuery(api.marketing.queries.listCoupons, { status: "active" });

  const villa = villas?.find((row) => row.slug === villaSlug) ?? null;
  const slug = slugFromName(name);
  const trimmed = name.trim();
  const request = requestText(trimmed && campaignId && (opens !== "villa" || villa)
    ? {
      name: trimmed, campaign_id: campaignId, opens,
      ...(opens === "villa" && villa ? { villa_slug: villa.slug } : {}), ...(couponId ? { coupon_id: couponId } : {}),
    }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <Field
        id={ids.name}
        label={t("rows.linkName")}
        hint={slug ? t("forms.trackingLink.shortLink", { value: `/${slug}` }) : t("forms.trackingLink.shortLinkLater")}
      >
        <Input
          id={ids.name}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_NAME}
          autoComplete="off"
          placeholder={t("forms.trackingLink.namePlaceholder")}
          aria-describedby={`${ids.name}-hint`}
          className="h-11"
        />
      </Field>

      <CampaignField id={ids.campaign} value={campaignId} onChange={setCampaignId} />

      <PillChoice
        name={ids.opens}
        legend={t("rows.linkOpens")}
        value={opens}
        onChange={setOpens}
        options={OPENS.map(({ value, key }) => ({ value, label: t(`values.choice.${key}`) }))}
      />

      <ExpandableContent open={opens === "villa"}>
        <Field id={ids.villa} label={t("rows.villaPage")} hint={villa && villa.status !== "active" ? t("forms.trackingLink.villaHidden") : undefined}>
          <PickerSelect
            id={ids.villa}
            value={villaSlug}
            onChange={setVillaSlug}
            options={villas?.map((row) => ({ value: row.slug, label: row.status === "active" ? row.name : t("forms.trackingLink.villaDraft", { name: row.name }) }))}
            placeholder={t("forms.trackingLink.chooseVilla")}
            describedBy={villa && villa.status !== "active" ? `${ids.villa}-hint` : undefined}
          />
        </Field>
      </ExpandableContent>

      <Field id={ids.coupon} label={withOptional(t("rows.linkCoupon"))}>
        <PickerSelect
          id={ids.coupon}
          value={couponId}
          onChange={setCouponId}
          options={coupons?.map((coupon) => ({ value: coupon._id, label: coupon.code }))}
          placeholder={t("forms.trackingLink.noCoupon")}
          none={t("forms.trackingLink.noCoupon")}
        />
      </Field>
    </div>
  );
}
