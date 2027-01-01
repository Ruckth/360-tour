import { SelectField } from "@/components/ui/select-field";
import { formatMoney } from "@/shared/format";


import { staffDateTime } from "@/shared/format/dates";
import { Disclosure } from "@/components/ui/disclosure";
import { useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { AffiliateRow, CreditRow } from 'convex/shared/marketingAffiliateTypes';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { Textarea } from "@/components/ui/textarea";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import {
  Callout,
  CopyButton,
  EditorClash,
  EditorSheet,
  NoticeBar,
  SheetForm,
  useEditorForm,
  useEditorSheet,
  useNotice,
} from "./MarketingBits";
import { useConfirm } from "../ConfirmDialog";
import { useMarketingAccess } from "./MarketingAccess";
import { canReadMarketingPersonalData } from "convex/shared/marketingPrivacy";
import { SearchBox } from "../admin-bulk";
import { CampaignPicker } from "./CampaignPicker";
import { errorText } from "@/shared/format/errors";
import { PARTNER_LOCALES, PARTNER_TYPES, type PartnerLocale } from "convex/shared/partnerPayout";
import { PARTNER_LOCALE_LABELS, PARTNER_TYPE_LABELS, matchesPartner, partnerSlug } from "./affiliates/partner-fields";
import { PartnerPortalSection } from "./affiliates/PartnerPortalSection";
import { DECISION_CHIPS, FLAG_LABEL } from "./affiliates/programme-copy";
import type {
  CampaignOption,
  CouponRow,
  MarketingActions,
  MarketingProperty,
} from "./types";

type SavePartner = FunctionArgs<typeof api.marketing.commands.saveAffiliate.saveAffiliate>;
type Decision = FunctionArgs<typeof api.marketing.commands.reviewCredit.reviewCredit>;
export type CreditDetail = FunctionReturnType<
  typeof api.marketing.affiliates.getCredit
>;
export type AffiliateActions = {
  save: (args: SavePartner) => Promise<unknown>;
  status: (
    args: FunctionArgs<typeof api.marketing.commands.setAffiliateStatus.setAffiliateStatus>,
  ) => Promise<unknown>;
  coupon: (
    args: FunctionArgs<typeof api.marketing.commands.assignCoupon.assignCoupon>,
  ) => Promise<unknown>;
  /** Makes the campaign picked with "+ New campaign"; left out when the role can't. */
  saveCampaign?: MarketingActions["saveCampaign"];
};

/** A credit's flags in words (programme-copy's FLAG_LABEL, the one source), unknown ones as written. */
const flagText = (flags: readonly string[]) =>
  [...new Set(flags.map((flag) => FLAG_LABEL[flag] ?? flag.replaceAll("_", " ")))].join(" · ");
function Field({
  label,
  id,
  children,
}: {
  label: string;
  id: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

export function AffiliatesView({
  partners,
  partial,
  campaigns,
  coupons,
  properties,
  canManage,
  actions,
  onSelectPartner,
  selectedPartner,
  focusedPartner,
  missingPartner,
  origin,
  portalEnabled = false,
  partnerTypes,
  lead,
  invitesInHeader = false,
  newPartner,
  children,
}: {
  partners: AffiliateRow[] | undefined;
  partial: boolean;
  campaigns: CampaignOption[] | undefined;
  coupons: CouponRow[] | undefined;
  properties: MarketingProperty[] | undefined;
  canManage: boolean;
  actions: AffiliateActions;
  origin: string;
  /** Partner sign-in is switched on, so the editor shows its portal section. */
  portalEnabled?: boolean;
  /** The programme's partner types (Settings); today's fixed list when absent. */
  partnerTypes?: { value: string; label: string }[];
  /** The programme overview above the list; `openPartner` opens a partner's editor. */
  lead?: (openPartner: (id: string) => void) => ReactNode;
  /** Partners are invited from the page header (partner sign-in on), so the list has no second New partner form. */
  invitesInHeader?: boolean;
  /** The New partner form opened from Invite partner › Add without invite (`?add=partner`); `onClose` drops it. */
  newPartner?: { open: boolean; onClose: () => void };
  selectedPartner: string;
  focusedPartner?: string;
  missingPartner?: boolean;
  onSelectPartner: (id: string) => void;
  children: ReactNode | ((partnerFilter: ReactNode) => ReactNode);
}) {
  const confirm = useConfirm();
  const sheet = useEditorSheet<{ partner?: AffiliateRow }>();
  // Opened by the page address rather than a button here, so closing it changes the address too.
  const adding = Boolean(newPartner?.open) && canManage && sheet.editing === null;
  async function closeAdding(saved: boolean) {
    if (saved) sheet.done();
    else if (!(await sheet.close())) return;
    newPartner?.onClose();
  }
  const { notice, show, clear } = useNotice();
  const [busy, setBusy] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const shown = (partners ?? []).filter((partner) => (!focusedPartner || partner._id === focusedPartner) && matchesPartner(partner, search));
  async function change(partner: AffiliateRow, status: AffiliateRow["status"]) {
    if (
      status === "archived" &&
      !(await confirm({
        title: `Archive ${partner.name}?`,
        description:
          "This permanently closes the partner to future referrals and disables partner aliases. Saved referral history stays available.",
        confirmLabel: "Archive partner",
        destructive: true,
      }))
    )
      return;
    setBusy(partner._id);
    try {
      await actions.status({ affiliateId: partner._id, status });
      show(`Partner ${status}`);
    } catch (error) {
      show(
        errorText(error, "Couldn’t change partner status."),
        "danger",
      );
    } finally {
      setBusy(null);
    }
  }
  const partnerFilter = (
      <div className="grid gap-1.5">
        <Label htmlFor="affiliate-filter">Referral partner</Label>
        <SelectField
          id="affiliate-filter"
          value={selectedPartner}
          onValueChange={onSelectPartner}
          options={[{ value: "all", label: "All partners" }, ...(partners ?? []).map(p => ({ value: p._id, label: p.name }))]}
        />
      </div>
  );
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-5 px-4 py-4 sm:px-6">
      {lead?.((id) => {
        const partner = partners?.find((p) => p._id === id);
        if (partner) sheet.open({ partner });
      })}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-[1_1_15rem]">
          <h2 className="text-lg font-semibold">Referral partners</h2>
          <p className="text-sm text-muted-foreground">
            {lead
              ? "Each partner's link, codes and status. Commission follows Settings."
              : "What each partner's guests paid. You approve referrals by hand; no commission is worked out."}
          </p>
        </div>
        {partners && partners.length > 1 ? (
          <SearchBox
            value={search}
            onChange={setSearch}
            label="Find a partner"
            placeholder="Name, code or link"
            maxLength={60}
            className="basis-60 sm:max-w-xs"
          />
        ) : null}
        {canManage && !invitesInHeader && (
          <Button
            onClick={() => sheet.open({})}
            disabled={
              !campaigns || (!campaigns.length && !actions.saveCampaign)
            }
          >
            New partner
          </Button>
        )}
      </div>
      <NoticeBar notice={notice} onClose={clear} />
      {partial && (
        <Callout tone="warning">
          Partner results are limited. Counts and totals may be incomplete.
        </Callout>
      )}
      {campaigns?.length === 0 && !actions.saveCampaign && (
        <Callout>Create a campaign before adding a partner.</Callout>
      )}
      {missingPartner && <p role="status">This partner is unavailable. Showing your referral partners.</p>}
      {partners === undefined ? (
        <p role="status">Loading partners…</p>
      ) : partners.length === 0 ? (
        <Callout title="No partners yet">
          Create a partner with a named link such as /r/anna. Only future
          referrals are tracked.
        </Callout>
      ) : (
        <>
        {search.trim() ? (
          <p role="status" className="text-sm text-muted-foreground">
            {shown.length ? `${shown.length} of ${partners.length} partners` : `No partner matches “${search.trim()}”.`}
          </p>
        ) : null}
        <ul className="divide-y divide-border md:grid md:grid-cols-2 md:gap-x-6 md:divide-y-0">
          {shown.map((partner) => (
            <li
              key={partner._id}
              className="grid min-w-0 gap-2.5 border-b border-border py-4 md:py-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-semibold">{partner.name}</h3>
                  <div className="flex items-center gap-1">
                    <span className="break-all font-mono text-sm">
                      {partner.canonicalPath}
                    </span>
                    <CopyButton
                      text={`${origin}${partner.canonicalPath}`}
                      label={`Copy ${partner.canonicalPath}`}
                    />
                  </div>
                </div>
                <span className="rounded-md bg-muted px-2 py-1 text-xs capitalize">
                  {partner.status}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                {partner.campaignName} · Link{" "}
                {partner.linkStatus ?? "unavailable"}
              </p>
              <p className="text-sm">
                {partner.summary.pending} pending · {partner.summary.approved}{" "}
                approved · {partner.summary.rejected} rejected ·{" "}
                {partner.summary.reversed} reversed
              </p>
              <p className="text-sm">
                Approved net collections:{" "}
                <strong>{formatMoney(partner.summary.approvedNet)}</strong>
                {partner.summary.partial ? " (partial)" : ""}
              </p>
              <p className="break-words text-xs text-muted-foreground">
                Coupons:{" "}
                {partner.coupons.map((c) => c.code).join(", ") || "None"}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ms-2 hover:bg-muted"
                  onClick={() => onSelectPartner(partner._id)}
                >
                  View referrals
                </Button>
                {canManage && partner.status !== "archived" && (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="hover:bg-muted"
                      onClick={() => sheet.open({ partner })}
                    >
                      Edit<span className="sr-only"> {partner.name}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="hover:bg-muted"
                      disabled={busy === partner._id}
                      onClick={() =>
                        void change(
                          partner,
                          partner.status === "active" ? "paused" : "active",
                        )
                      }
                    >
                      {partner.status === "active" ? "Pause" : "Activate"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10"
                      disabled={busy === partner._id}
                      onClick={() => void change(partner, "archived")}
                    >
                      Archive<span className="sr-only"> {partner.name}</span>
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
        </>
      )}
      {typeof children === "function" ? children(partnerFilter) : <>{partnerFilter}{children}</>}
      <EditorSheet
        open={sheet.editing !== null || adding}
        onClose={() => void (adding ? closeAdding(false) : sheet.close())}
        header={
          <>
            <SheetTitle>
              {sheet.editing?.partner
                ? `Edit ${sheet.editing.partner.name}`
                : "New partner"}
            </SheetTitle>
            <SheetDescription>
              {sheet.editing?.partner ? "Changes apply to future referrals." : "Nothing is sent to the partner."}
            </SheetDescription>
          </>
        }
      >
        {(sheet.editing || adding) && campaigns && coupons && properties && (
          <PartnerEditor
            key={sheet.editing?.key ?? "add"}
            partner={
              sheet.editing
                ? partners?.find((p) => p._id === sheet.editing?.partner?._id) ?? sheet.editing.partner
                : undefined
            }
            campaigns={campaigns}
            coupons={coupons}
            properties={properties}
            actions={actions}
            portalEnabled={portalEnabled}
            partnerTypes={partnerTypes}
            onDirtyChange={sheet.setDirty}
            onCancel={() => void (adding ? closeAdding(false) : sheet.close())}
            onDone={() => {
              if (adding) void closeAdding(true);
              else sheet.done();
              show("Partner saved");
            }}
          />
        )}
      </EditorSheet>
    </div>
  );
}

const PARTNER_FIELD_LABELS = {
  name: "Partner name", slug: "Link name", campaignId: "Campaign", contactEmail: "Contact email", startsOn: "Starts", endsOn: "Ends",
  notes: "Notes", propertySlugs: "Eligible properties", partnerType: "Partner type", contactPhone: "Phone", lineId: "LINE ID", locale: "Portal language",
};

function PartnerEditor({
  partner,
  campaigns,
  coupons,
  properties,
  actions,
  portalEnabled,
  partnerTypes = PARTNER_TYPES.map((value) => ({ value, label: PARTNER_TYPE_LABELS[value] })),
  onDirtyChange,
  onCancel,
  onDone,
}: {
  partner?: AffiliateRow;
  campaigns: CampaignOption[];
  coupons: CouponRow[];
  properties: MarketingProperty[];
  actions: AffiliateActions;
  portalEnabled: boolean;
  partnerTypes?: { value: string; label: string }[];
  onDirtyChange: (dirty: boolean) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const editor = useEditorForm(
    () => ({
      name: partner?.name ?? "",
      slug: partner?.slug ?? "",
      campaignId: partner?.campaignId ?? campaigns[0]?._id ?? "",
      contactEmail: partner?.contactEmail ?? "",
      startsOn: partner?.startsOn ?? "",
      endsOn: partner?.endsOn ?? "",
      notes: partner?.notes ?? "",
      propertySlugs: partner?.propertySlugs ?? [],
      partnerType: partner?.partnerType ?? "",
      contactPhone: partner?.contactPhone ?? "",
      lineId: partner?.lineId ?? "",
      locale: (partner?.locale ?? "") as PartnerLocale | "",
    }),
    onDirtyChange,
    partner && { version: partner.updatedAt },
  );
  const { form, set } = editor;
  // Contacts and notes this person isn't shown have no boxes: empty ones would look as if nothing was saved. Saving keeps them.
  const access = useMarketingAccess();
  const contactHidden = Boolean(partner) && !canReadMarketingPersonalData(access);
  // The link name follows the partner name until someone types in it; a saved partner's is permanent.
  const [slugEdited, setSlugEdited] = useState(!!partner);
  const [moreOpen, setMoreOpen] = useState(
    () =>
      !!(
        partner?.contactEmail ||
        partner?.contactPhone ||
        partner?.lineId ||
        partner?.locale ||
        partner?.startsOn ||
        partner?.endsOn ||
        partner?.notes ||
        partner?.propertySlugs?.length
      ),
  );
  const datesInvalid = !!(
    form.startsOn &&
    form.endsOn &&
    form.startsOn > form.endsOn
  );
  const validation = !form.name.trim()
    ? "Enter a partner name."
    : !/^[a-z0-9][a-z0-9-]{0,29}$/.test(form.slug)
      ? "Enter a link name using 1–30 lowercase letters, numbers or hyphens."
      : !form.campaignId
        ? "Choose a campaign."
        : form.startsOn && form.endsOn && form.startsOn > form.endsOn
          ? "The end date must be on or after the start date."
          : "";
  const [coupon, setCoupon] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponError, setCouponError] = useState("");
  async function assign(couponId: Id<"coupons"> | null) {
    if (!partner) return;
    setCouponBusy(true);
    setCouponError("");
    try {
      await actions.coupon({ affiliateId: partner._id, couponId });
      setCoupon("");
    } catch (error) {
      setCouponError(
        errorText(error, "Couldn’t change coupon assignment."),
      );
    } finally {
      setCouponBusy(false);
    }
  }
  return (
    <SheetForm
      saving={editor.saving}
      error={editor.saveError}
      submitLabel="Save"
      onCancel={onCancel}
      onSubmit={(event) => {
        // The end date sits under More options; open it so the error can take focus.
        if (datesInvalid && form.name.trim() && form.campaignId)
          flushSync(() => setMoreOpen(true));
        void editor.submit(
          event,
          !form.name.trim()
            ? "partner-name"
            : !/^[a-z0-9][a-z0-9-]{0,29}$/.test(form.slug)
              ? "partner-slug"
              : !form.campaignId
                ? "partner-campaign"
                : form.startsOn && form.endsOn && form.startsOn > form.endsOn
                  ? "partner-end"
                  : undefined,
          async () => {
            await actions.save({
              ...form,
              ...(partner ? { expectedUpdatedAt: editor.version } : {}),
              id: partner?._id,
              campaignId: form.campaignId as Id<"marketingCampaigns">,
              contactEmail: form.contactEmail || undefined,
              partnerType: form.partnerType || undefined,
              contactPhone: form.contactPhone || undefined,
              lineId: form.lineId || undefined,
              locale: form.locale || undefined,
              startsOn: form.startsOn || undefined,
              endsOn: form.endsOn || undefined,
              notes: form.notes || undefined,
            });
            onDone();
          },
          "Couldn’t save partner.",
        );
      }}
    >
      <EditorClash editor={editor} labels={PARTNER_FIELD_LABELS} say={(key, values) => {
        if (key === "campaignId") return campaigns.find((item) => item._id === values.campaignId)?.name ?? "another campaign";
        if (key === "partnerType") return partnerTypes.find((type) => type.value === values.partnerType)?.label ?? values.partnerType;
        if (key === "locale") return values.locale ? PARTNER_LOCALE_LABELS[values.locale] : "not set";
        if (key === "propertySlugs") return values.propertySlugs.map((slug) => properties.find((item) => item.slug === slug)?.name ?? slug).join(", ") || "every property";
        return String(values[key]);
      }} />
      {editor.submitted && validation && (
        <p role="alert" className="text-sm text-destructive">
          {validation}
        </p>
      )}
      <Field label="Partner name" id="partner-name">
        <Input
          id="partner-name"
          required
          maxLength={120}
          value={form.name}
          onChange={(e) => {
            set("name", e.target.value);
            if (!slugEdited) set("slug", partnerSlug(e.target.value));
          }}
        />
      </Field>
      <Field label="Permanent link name" id="partner-slug">
        <Input
          id="partner-slug"
          required
          pattern="[a-z0-9][a-z0-9-]{0,29}"
          disabled={!!partner}
          value={form.slug}
          onChange={(e) => {
            set("slug", e.target.value.toLowerCase());
            setSlugEdited(true);
          }}
        />
        <p className="text-xs text-muted-foreground">
          /r/{form.slug || "anna"} · 1–30 lowercase letters, numbers or hyphens
        </p>
      </Field>
      <Field label="Campaign" id="partner-campaign">
        <CampaignPicker
          id="partner-campaign"
          value={form.campaignId}
          onChange={(value) =>
            set("campaignId", value as Id<"marketingCampaigns">)
          }
          campaigns={campaigns}
          onCreate={actions.saveCampaign}
          defaults={{
            name: form.name.trim()
              ? `${form.name.trim()} referrals`
              : "Partner referrals",
            source: "partner",
            medium: "affiliate",
          }}
        />
      </Field>
      <Field label="Partner type" id="partner-type">
        <SelectField
          id="partner-type"
          value={form.partnerType}
          onValueChange={(value) => set("partnerType", value)}
          options={[
            { value: "", label: "Not set" },
            ...partnerTypes,
            // A type removed in Settings stays on the partner until someone picks another.
            ...(form.partnerType && !partnerTypes.some((type) => type.value === form.partnerType) ? [{ value: form.partnerType, label: form.partnerType }] : []),
          ]}
        />
      </Field>
      <Disclosure
        label="More"
        hint={contactHidden ? "language, villas, dates" : "contact, language, villas, dates, notes"}
        open={moreOpen}
        onOpenChange={setMoreOpen}
        className="border-t border-border"
        contentClassName="grid gap-4 pt-1"
      >
          {contactHidden ? <p className="text-sm text-muted-foreground">You can’t see this partner’s contacts or notes. Saving keeps them.</p> : <>
          <Field label="Contact email (optional)" id="partner-email">
            <Input
              id="partner-email"
              type="email"
              value={form.contactEmail}
              onChange={(e) => set("contactEmail", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Used to flag possible self-referrals for manual review.
            </p>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone (optional)" id="partner-phone">
              <Input
                id="partner-phone"
                type="tel"
                value={form.contactPhone}
                onChange={(e) => set("contactPhone", e.target.value)}
              />
            </Field>
            <Field label="LINE ID (optional)" id="partner-line">
              <Input
                id="partner-line"
                maxLength={21}
                value={form.lineId}
                onChange={(e) => set("lineId", e.target.value)}
              />
            </Field>
          </div>
          </>}
          <Field label="Portal language" id="partner-locale">
            <SelectField
              id="partner-locale"
              value={form.locale}
              onValueChange={(value) => set("locale", value as PartnerLocale | "")}
              options={[{ value: "", label: "Not set (Thai)" }, ...PARTNER_LOCALES.map((value) => ({ value, label: PARTNER_LOCALE_LABELS[value] }))]}
            />
          </Field>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">
              Eligible properties
            </legend>
            <p className="text-xs text-muted-foreground">
              Leave all unchecked to allow every property.
            </p>
            {properties.map((p) => (
              <label key={p._id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.propertySlugs.includes(p.slug)}
                  onChange={(e) =>
                    set(
                      "propertySlugs",
                      e.target.checked
                        ? [...form.propertySlugs, p.slug]
                        : form.propertySlugs.filter((s) => s !== p.slug),
                    )
                  }
                />
                {p.name}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Starts on (optional)" id="partner-start">
              <Input
                id="partner-start"
                type="date"
                value={form.startsOn}
                onChange={(e) => set("startsOn", e.target.value)}
              />
            </Field>
            <Field label="Ends on (optional)" id="partner-end">
              <Input
                id="partner-end"
                type="date"
                value={form.endsOn}
                onChange={(e) => set("endsOn", e.target.value)}
              />
            </Field>
          </div>
          {contactHidden ? null : <Field label="Notes" id="partner-notes">
            <Textarea
              id="partner-notes"
              maxLength={4000}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </Field>}
      </Disclosure>
      {partner && portalEnabled && (
        <PartnerPortalSection affiliateId={partner._id} locale={partner.locale ?? "th"} canManage />
      )}
      {partner && (
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <h3 className="text-sm font-semibold">Unique partner coupons</h3>
          <p className="text-xs text-muted-foreground">
            Assigned codes:{" "}
            {partner.coupons.map((c) => c.code).join(", ") || "None"}.
            Assignments apply to future sales and do not change saved referral
            history.
          </p>
          <SelectField
            aria-label="Coupon to assign"
            value={coupon}
            onValueChange={setCoupon}
            options={[
              { value: "", label: "Choose a coupon" },
              ...coupons.filter(c => !c.affiliateId || c.affiliateId === partner._id).map(c => ({ value: c._id, label: c.code })),
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!coupon || couponBusy}
              onClick={() => void assign(coupon as Id<"coupons">)}
            >
              Assign coupon
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!partner.coupons.length || couponBusy}
              onClick={() => void assign(null)}
            >
              Remove all coupon assignments
            </Button>
          </div>
          {couponError && (
            <p role="alert" className="text-sm text-destructive">
              {couponError}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Coupon assignment is saved immediately.
          </p>
        </div>
      )}
    </SheetForm>
  );
}

export function CreditList({
  credits,
  partnerName = "All partners",
  partnerFilter,
  partial,
  state,
  onState,
  onOpen,
}: {
  credits: CreditRow[] | undefined;
  partnerName?: string;
  partnerFilter?: ReactNode;
  partial: boolean;
  state: string;
  onState: (value: string) => void;
  onOpen: (credit: CreditRow) => void;
}) {
  return (
    <section className="grid gap-3" aria-label="Referral credit review">
      <h2 className="text-lg font-semibold">Referral credit review</h2>
      <div className="grid gap-2 sm:grid-cols-2">
      {partnerFilter}
      <label className="grid gap-1.5 text-sm font-medium">
      Credit status
      <SelectField
        aria-label="Credit status"
        value={state}
        onValueChange={onState}
        options={["all", "pending", "approved", "rejected", "reversed"].map(value => ({
          value, label: value === "all" ? "All statuses" : value[0].toUpperCase() + value.slice(1),
        }))}
      />
      </label>
      </div>
      {partial && (
        <Callout tone="warning">
          This queue is limited. Filter by partner and status to narrow the
          results.
        </Callout>
      )}
      {credits !== undefined && (
        <p role="status" className="text-sm text-muted-foreground">
          {credits.length}{partial ? "+" : ""} results · {partnerName} · {state === "all" ? "All statuses" : state[0].toUpperCase() + state.slice(1)}
        </p>
      )}
      {credits === undefined ? (
        <p role="status">Loading credits…</p>
      ) : credits.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No referrals match these filters. Existing sales are not backfilled.
        </p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {credits.map((c) => (
            <li
              key={c._id}
              className="flex min-w-0 flex-wrap items-center gap-3 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {c.ref} · {c.label}
                </p>
                <p className="text-sm text-muted-foreground">
                  {c.affiliateName ?? "Partner needs review"} · {c.state} ·{" "}
                  {c.eligible ? "Eligible" : "Not eligible for approval"}
                </p>
                {c.flags.length > 0 && (
                  <p className="text-sm text-amber-800 dark:text-amber-300">
                    {flagText(c.flags)}
                  </p>
                )}
              </div>
              <span className="text-sm tabular-nums">
                Net {formatMoney(c.eligibleNet)}
              </span>
              <Button size="sm" variant="ghost" className="hover:bg-muted" onClick={() => onOpen(c)}>
                Review {c.ref}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CreditReview({
  detail,
  canReview,
  onReview,
  onRefresh,
  onClose,
}: {
  detail: CreditDetail | undefined;
  canReview: boolean;
  onReview: (args: Decision) => Promise<unknown>;
  onRefresh: (creditId: Id<"affiliateCredits">) => Promise<unknown>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [candidate, setCandidate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const credit = detail?.credit;
  const candidates = credit?.candidates;
  const partnerOptions = useMemo(() => {
    const partners = new Map<string, { name: string; origins: Set<string> }>();
    for (const { affiliateId, name, origin, eligible } of candidates ?? []) {
      if (!eligible) continue;
      const partner = partners.get(affiliateId);
      if (partner) partner.origins.add(origin);
      else partners.set(affiliateId, { name, origins: new Set([origin]) });
    }
    return Array.from(partners, ([value, { name, origins }]) => ({
      value, label: `${name} (${[...origins].join(", ")})`,
    }));
  }, [candidates]);
  async function decide(decision: "approved" | "rejected") {
    if (!credit) return;
    setBusy(true);
    setError("");
    try {
      await onReview({
        creditId: credit._id,
        decision,
        reason,
        expectedRevision: credit.revision,
        affiliateId: candidate
          ? (candidate as Id<"marketingAffiliates">)
          : undefined,
      });
      setReason("");
    } catch (e) {
      setError(
        errorText(
          e,
          "Couldn’t review this credit. Refresh and try again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>
            {credit ? `Referral ${credit.ref}` : "Referral detail"}
          </SheetTitle>
          <SheetDescription>
            Review the frozen referral candidates and current collections.
            Decisions are recorded in the history.
          </SheetDescription>
        </>
      }
    >
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5">
        {detail === undefined ? (
          <p role="status">Loading referral…</p>
        ) : !credit ? (
          <p>Referral no longer available.</p>
        ) : (
          <>
            <p>
              {credit.label} ·{" "}
              <strong className="capitalize">{credit.state}</strong> · Revision{" "}
              {credit.revision}
            </p>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>Eligible net collections</dt>
              <dd>{formatMoney(credit.eligibleNet)}</dd>
              <dt>Approved net collections</dt>
              <dd>{formatMoney(credit.approvedNet)}</dd>
            </dl>
            {!credit.eligible && (
              <Callout tone="warning">
                This sale is unpaid, not settled, cancelled, refunded, or
                otherwise ineligible. Approval is unavailable.
              </Callout>
            )}
            {credit.flags.length > 0 && (
              <Callout tone="warning" title="Review flags">
                {flagText(credit.flags)}
              </Callout>
            )}
            <div className="grid gap-2">
              <h3 className="font-semibold">Saved candidates</h3>
              {credit.candidates.map((c, i) => (
                <p className="text-sm" key={`${c.affiliateId}-${i}`}>
                  {c.name} · /r/{c.slug} · {c.origin} ·{" "}
                  {c.eligible
                    ? "eligible when captured"
                    : (c.reason ?? "ineligible when captured")}
                </p>
              ))}
            </div>
            {(credit.reasonHidden || credit.reason) && (
              <p className="text-sm">
                Last decision:{" "}
                {credit.reasonHidden ? "Reason hidden" : credit.reason}
              </p>
            )}
            {canReview && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    await onRefresh(credit._id);
                  } catch (e) {
                    setError(errorText(e, "Couldn’t refresh credit."));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Refresh eligibility
              </Button>
            )}
            {canReview && credit.state === "pending" && (
              <>
                <Field label="Partner to credit" id="credit-candidate">
                  <SelectField
                    id="credit-candidate"
                    value={candidate}
                    onValueChange={setCandidate}
                    options={[
                      { value: "", label: credit.flags.includes("affiliate_conflict") ? "Choose a partner to resolve conflict" : "Use saved partner" },
                      ...partnerOptions,
                    ]}
                  />
                </Field>
                <ReasonField
                  id="credit-reason"
                  label="Decision reason"
                  chips={DECISION_CHIPS}
                  maxLength={1000}
                  value={reason}
                  onChange={setReason}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={
                      busy ||
                      !credit.eligible ||
                      !reason.trim() ||
                      (credit.flags.includes("affiliate_conflict") &&
                        !candidate)
                    }
                    onClick={() => void decide("approved")}
                  >
                    Approve referral credit
                  </Button>
                  <Button
                    variant="ghost"
                    className="text-destructive hover:bg-destructive/10"
                    disabled={busy || !reason.trim()}
                    onClick={() => void decide("rejected")}
                  >
                    Reject referral credit
                  </Button>
                </div>
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <h3 className="font-semibold">Credit history</h3>
            {detail?.partial && (
              <Callout tone="warning">
                Only the most recent history entries are shown.
              </Callout>
            )}
            <ol className="grid gap-3">
              {detail?.history.map((h) => (
                <li
                  key={h._id}
                  className="rounded-lg border border-border p-3 text-sm"
                >
                  <p>
                    Revision {h.revision} · {h.kind.replaceAll("_", " ")} ·{" "}
                    {h.state}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {staffDateTime(h.recordedAt)}{" "}
                    (Bangkok) · {h.actor}
                  </p>
                  <p>
                    Net {formatMoney(h.eligibleNet)} · Approved {formatMoney(h.approvedNet)}
                  </p>
                  {(h.reasonHidden || h.reason) && (
                    <p>{h.reasonHidden ? "Reason hidden" : h.reason}</p>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </EditorSheet>
  );
}
