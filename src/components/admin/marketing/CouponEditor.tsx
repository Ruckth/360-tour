"use client";

import { Disclosure } from "@/components/ui/disclosure";
import type { Id } from "convex/_generated/dataModel";
import { normalizeCouponCode } from "convex/shared/offers";
import { ArrowLeft, Lock, QrCode } from "lucide-react";
import { canEditMarketing, useMarketingAccess } from "./MarketingAccess";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Card } from "@/components/ui/card";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel as Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useConfirm } from "../ConfirmDialog";
import { StatusBadge } from "../StatusBadge";
import { Callout, FieldError, FieldHint, NoticeBar, useConfirmedChange, useNotice, type Notice } from "./MarketingBits";
import { CouponLedger } from "./CouponLedger";
import { CouponQrDialog, couponCardLink, type CouponQrActions } from "./CouponQrDialog";
import { TestQuotePanel, type QuoteServiceCatalog } from "./TestQuotePanel";
import { CouponMoreRules, CouponScopeFields, MORE_RULE_KEYS, usesMoreRules } from "./CouponEditorRules";
import { CouponLinksCard, CouponStatusCard, CouponSummaryCard, CouponVersionsCard } from "./CouponEditorSidebar";
import {
  EMPTY_COUPON_FORM,
  couponFormErrors,
  couponFormFrom,
  couponFormKey,
  couponRulesFrom,
  discountEcho,
  discountFieldText,
  discountFromText,
  rulesChanged,
  type CouponForm,
  type CouponFormErrors,
} from "./coupon-form";
import {
  COUPON_STATE,
  afterStays,
  benefitLabel,
  couponItemsLabel,
  couponState,
  marketingErrorText,
} from "./marketing-format";
import type { CampaignOption, CouponDetail, CouponRow, CouponStatus, MarketingActions, MarketingProperty } from "./types";

/** Shop W12a: whether the switch admits item kinds and branch limits, and the branches to choose from. */
export type CouponScopeOptions = { expanded: boolean; branches: { _id: Id<"branches">; name: string }[] };
type CouponEditorProps = {
  /** New coupon, or an existing one: `undefined` while loading, `null` when it doesn't exist. */
  detail?: CouponDetail | null;
  isNew: boolean;
  coupons?: CouponRow[];
  campaigns?: CampaignOption[];
  properties?: MarketingProperty[];
  today: string;
  listHref: string;
  /** Where short links live, and the name printed on the QR card. */
  origin: string;
  brand: string;
  serviceCatalog?: QuoteServiceCatalog;
  onQuoteOpen?: () => void;
  actions: Pick<MarketingActions, "saveCoupon" | "setCouponStatus" | "testQuote"> & CouponQrActions;
  /** After the first save of a new coupon, e.g. to move to its page. */
  onCreated: (couponId: Id<"coupons">) => void;
  /** Renders the change history of a saved coupon (MarketingScreens passes RecordHistoryPanel). */
  history?: (couponId: Id<"coupons">) => ReactNode;
  /** Renders a saved coupon's refusal counts (MarketingScreens passes CouponRefusalsCard). */
  refusals?: (couponId: Id<"coupons">) => ReactNode;
  /** Absent or loading: item kinds and branch limits stay hidden, as with the switch off. */
  scopeOptions?: CouponScopeOptions;
};

/**
 * What the first save said, kept for the coupon's own page: `onCreated` moves there, and the
 * builder is mounted again for the saved coupon.
 */
const savedNotices = new Map<string, Notice & { retryPublish?: boolean }>();

export function CouponEditor({ detail, isNew, coupons, campaigns, properties, today, listHref, origin, brand, actions, onCreated, history, refusals, serviceCatalog, onQuoteOpen, scopeOptions }: CouponEditorProps) {
  const { capabilities } = useMarketingAccess();
  if (isNew && !capabilities.draft) return <div className="mx-auto max-w-3xl p-6"><h2 className="text-xl font-semibold">Creating coupons requires draft access</h2><ButtonLink href={listHref} variant="outline" className="mt-3">Back to coupons</ButtonLink></div>;
  if (!isNew && detail === undefined) return <EditorSkeleton />;
  if (!isNew && detail === null) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:px-6">
        <Card className="grid justify-items-center gap-3 px-4 py-12 text-center">
          <p className="text-base font-semibold text-foreground">Coupon not found</p>
          <p className="max-w-md text-sm text-muted-foreground">It may have been removed, or the address is wrong.</p>
          <ButtonLink href={listHref} size="sm" variant="outline">
            Back to coupons
          </ButtonLink>
        </Card>
      </div>
    );
  }
  if (!campaigns || !properties || !coupons) return <EditorSkeleton />;
  return (
    <CouponBuilder
      key={detail?._id ?? "new"}
      detail={detail ?? undefined}
      serviceCatalog={serviceCatalog}
      onQuoteOpen={onQuoteOpen}
      coupons={coupons}
      campaigns={campaigns}
      properties={properties}
      today={today}
      listHref={listHref}
      origin={origin}
      brand={brand}
      actions={actions}
      onCreated={onCreated}
      history={history}
      refusals={refusals}
      scopeOptions={scopeOptions}
    />
  );
}

function EditorSkeleton() {
  return (
    <div role="status" className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-4 sm:px-6">
      <span className="sr-only">Loading coupon</span>
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-4">
        <div className="grid gap-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  );
}

function CouponBuilder({
  serviceCatalog,
  onQuoteOpen,
  detail,
  coupons,
  campaigns,
  properties,
  today,
  listHref,
  origin,
  brand,
  actions,
  onCreated,
  history,
  refusals,
  scopeOptions,
}: {
  detail?: CouponDetail;
  serviceCatalog?: QuoteServiceCatalog;
  onQuoteOpen?: () => void;
  coupons: CouponRow[];
  campaigns: CampaignOption[];
  properties: MarketingProperty[];
  today: string;
  listHref: string;
  origin: string;
  brand: string;
  actions: CouponEditorProps["actions"];
  onCreated: CouponEditorProps["onCreated"];
  history?: CouponEditorProps["history"];
  refusals?: CouponEditorProps["refusals"];
  scopeOptions?: CouponScopeOptions;
}) {
  const access = useMarketingAccess();
  const canEdit = canEditMarketing(access, detail);
  const canPublish = access.capabilities.publish;
  const id = useId();
  const confirm = useConfirm();
  const { notice, show, clear } = useNotice();
  const baseline = detail ? couponFormFrom(detail) : EMPTY_COUPON_FORM;
  const [form, setForm] = useState<CouponForm>(baseline);
  // The discount as typed ("20%" or "500"); the form keeps its kind and number.
  const [discountText, setDiscountText] = useState(() => discountFieldText(baseline));
  const [moreOpen, setMoreOpen] = useState(() => usesMoreRules(baseline));
  const [submitted, setSubmitted] = useState(false);
  const changeInProgress = useRef(false);
  const [saving, setSaving] = useState(false);
  const [retryPublish, setRetryPublish] = useState(() => Boolean(detail && savedNotices.get(detail._id)?.retryPublish));
  const [qrOpen, setQrOpen] = useState(false);
  const { pending: statusPending, run } = useConfirmedChange<Id<"coupons">>(show);
  const statusBusy = statusPending !== null;
  const set = <K extends keyof CouponForm>(key: K, value: CouponForm[K]) => setForm((current) => ({ ...current, [key]: value }));

  // The first save of a new coupon reports here, on the coupon's own page.
  useEffect(() => {
    const saved = detail ? savedNotices.get(detail._id) : undefined;
    if (!saved || !detail) return;
    savedNotices.delete(detail._id);
    show(saved.text, saved.tone);
  }, [detail, show]);

  const archived = detail?.status === "archived";
  const codeLocked = (detail?.used ?? 0) > 0;
  const takenCodes = coupons.filter((coupon) => coupon._id !== detail?._id).map((coupon) => coupon.code);
  const errors: CouponFormErrors = couponFormErrors(form, { takenCodes, used: detail?.used });
  const firstError = (Object.keys(errors) as (keyof CouponFormErrors)[])[0];
  const shown = (key: keyof CouponFormErrors) => (submitted ? errors[key] : undefined);
  const rules = couponRulesFrom(form);
  const validDiscount = !errors.value && Number(form.value.replace(/,/g, "")) > 0;
  const itemsText = couponItemsLabel(rules.eligibleKinds);
  const summaryScope = form.scope === "accommodation" ? "Stays" : form.scope === "services" ? itemsText : `Stays${afterStays(rules.eligibleKinds)}`;
  const expanded = scopeOptions?.expanded ?? false;
  // With the switch off, a coupon that already covers more than services shows what it covers, read-only.
  const showItems = form.scope !== "accommodation" && (expanded || Boolean(detail?.rules.eligibleKinds));
  // Open branches, then any saved branch that has since closed, so staff can still see and remove it.
  const openBranches = scopeOptions?.branches ?? [];
  const branchChoices = [
    ...openBranches,
    ...form.branches.filter((saved) => !openBranches.some((branch) => branch._id === saved)).map((saved) => ({ _id: saved as Id<"branches">, name: "Closed branch" })),
  ];
  // With the switch off, a coupon limited to branches shows them, read-only.
  const showBranches = form.scope === "services" && (expanded ? branchChoices.length > 0 : form.branches.length > 0);
  const branchCount = rules.branchIds?.length ?? 0;
  // Switch off: a coupon with item kinds or branches may keep them exactly, or drop them all (saveCoupon).
  const savedLimits = !expanded && (Boolean(rules.eligibleKinds) || branchCount > 0);
  const code = normalizeCouponCode(form.code);
  const changedRules = detail ? rulesChanged(rules, detail.rules) : true;
  // Compared on what would be saved, so formatting ("1500" vs "1,500"), villa order or spaces aren't edits.
  const formKey = couponFormKey(form);
  const dirty = formKey !== couponFormKey(baseline);
  const nextVersion = (detail?.currentVersion ?? 0) + 1;
  const villaName = (slug: string) => properties.find((property) => property.slug === slug)?.name ?? slug;
  const state = detail ? couponState(detail, today) : null;
  const liveCampaigns = campaigns.filter((campaign) => campaign.status !== "archived" || campaign._id === form.campaignId);
  // The QR card needs a published coupon, and either a live link or the rights to make one.
  const cardLink = detail ? couponCardLink(detail.links) : undefined;
  const canQr = detail?.status === "active" && (cardLink?.status === "active" || (access.capabilities.draft && canPublish));

  // A new coupon has no version yet, so it says nothing about versions until it is saved.
  const saveHint = !canEdit ? "Read-only for your Marketing role" : !detail
    ? ""
    : !dirty
      ? "No changes"
      : changedRules
        ? `Saving creates version ${nextVersion}`
        : "Saving keeps version " + detail.currentVersion;

  function focusError(key: keyof CouponFormErrors) {
    if (MORE_RULE_KEYS.includes(key)) setMoreOpen(true);
    // After the disclosure has opened.
    window.requestAnimationFrame(() => document.getElementById(`${id}-${key}`)?.focus());
  }

  const quotePreview = canEdit && !archived && (dirty || !detail) ? {
    couponId: detail?._id,
    rules,
    key: formKey,
    validate() {
      setSubmitted(true);
      if (firstError) focusError(firstError);
      return !firstError;
    },
  } : undefined;
  const quoteScope = quotePreview?.rules ?? detail?.rules ?? rules;
  const quotePanel = (
    <TestQuotePanel
      code={quotePreview ? code : detail?.code}
      savedVersion={detail?.currentVersion}
      preview={quotePreview}
      scope={quoteScope.scope}
      properties={properties}
      today={today}
      testQuote={actions.testQuote}
      serviceCatalog={serviceCatalog}
    />
  );

  /** Saves the form; with "publish" it confirms first, then publishes only after the save succeeded. */
  async function save(intent: "save" | "publish") {
    if (!canEdit || (intent === "publish" && !canPublish) || changeInProgress.current) return;
    changeInProgress.current = true;
    try {
      setSubmitted(true);
      if (firstError) {
        focusError(firstError);
        return;
      }
      if (
        intent === "publish" &&
        !(await confirm({ title: `Publish ${code}?`, description: "Guests can use it from now on, within its dates and limits.", confirmLabel: "Save & publish" }))
      )
        return;
      setSaving(true);
      const campaignId = form.campaignId ? (form.campaignId as Id<"marketingCampaigns">) : undefined;
      let result: Awaited<ReturnType<typeof actions.saveCoupon>>;
      try {
        result = await actions.saveCoupon({ couponId: detail?._id, code, campaignId, ...rules });
      } catch (error) {
        show(marketingErrorText(error, "Couldn’t save the coupon."), "danger");
        setSaving(false);
        return;
      }
      setSubmitted(false);
      // Show what was stored (normalised code, sorted villas, trimmed terms, formatted numbers).
      const stored = couponFormFrom({ code, campaignId, rules });
      setForm(stored);
      setDiscountText(discountFieldText(stored));
      let saved: Notice & { retryPublish?: boolean } = { tone: "success", text: detail ? (changedRules ? `Saved version ${result.version}` : "Saved") : `Saved ${code} as a draft` };
      if (intent === "publish") {
        try {
          await actions.setCouponStatus({ couponId: result.couponId, status: "active" });
          saved = { tone: "success", text: `${code} is live` };
        } catch (error) {
          saved = { tone: "danger", retryPublish: true, text: `Saved ${code} as a draft, but it isn’t live. ${marketingErrorText(error, "Publishing failed.")}` };
        }
      }
      setSaving(false);
      if (!detail) {
        savedNotices.set(result.couponId, saved);
        onCreated(result.couponId);
      } else {
        setRetryPublish(Boolean(saved.retryPublish));
        show(saved.text, saved.tone);
      }
    } finally {
      changeInProgress.current = false;
    }
  }

  async function changeStatus(status: CouponStatus) {
    if (!detail || !canPublish || changeInProgress.current) return;
    changeInProgress.current = true;
    try {
      const copy: Record<CouponStatus, { title: string; description: string; label: string; done: string }> = {
        active: {
          title: detail.status === "draft" ? `Publish ${detail.code}?` : `Resume ${detail.code}?`,
          description:
            detail.status === "draft"
              ? "Guests can use it from now on, within its dates and limits. Links that suggest it start showing the offer."
              : "Guests can use it again, within its dates and limits.",
          label: detail.status === "draft" ? "Publish" : "Resume",
          done: detail.status === "draft" ? `${detail.code} is live` : `${detail.code} resumed`,
        },
        paused: {
          title: `Pause ${detail.code}?`,
          description: "New quotes stop using it. Links that suggest it keep working, without the offer.",
          label: "Pause coupon",
          done: `${detail.code} paused`,
        },
        archived: {
          title: `Archive ${detail.code}?`,
          description: "It can’t be used or edited again. Its versions and history stay.",
          label: "Archive coupon",
          done: `${detail.code} archived`,
        },
        draft: { title: "", description: "", label: "", done: "" },
      };
      const text = copy[status];
      if (dirty && status === "active" && !(await confirm({ title: "Save your changes first?", description: "Publishing uses the saved version. Your unsaved edits stay in the form.", confirmLabel: "Publish saved version" }))) return;
      await run(
        detail._id,
        { title: text.title, description: text.description, confirmLabel: text.label, destructive: status === "archived" },
        async () => {
          await actions.setCouponStatus({ couponId: detail._id, status });
          setRetryPublish(false);
        },
        text.done,
        "Couldn’t change the coupon.",
      );
    } finally {
      changeInProgress.current = false;
    }
  }

  useUnsavedGuard(dirty);

  const field = (key: keyof CouponFormErrors) => ({
    id: `${id}-${key}`,
    "aria-invalid": shown(key) ? true : undefined,
    "aria-describedby": [
      shown(key) && `${id}-${key}-error`,
      (["maxSaving", "minSubtotal", "minNights", "usageLimit", "budget"].includes(key) || key === "code" && codeLocked || key === "value" && !shown(key) && discountEcho(form, properties)) && `${id}-${key}-hint`,
    ].filter(Boolean).join(" ") || undefined,
  });
  const err = (key: keyof CouponFormErrors) => <FieldError id={`${id}-${key}-error`}>{shown(key)}</FieldError>;
  const disabled = archived || !canEdit || saving;

  const spinner = saving ? <Spinner label="Saving" className="text-current" /> : null;
  // One primary action: Save & publish for a new coupon, QR card for a live one with nothing to save.
  const headerActions = () =>
    !detail ? (
      !canEdit ? null : canPublish ? (
        <>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void save("save")}>Save as draft</Button>
          <Button type="button" size="sm" disabled={saving} onClick={() => void save("publish")}>
            {spinner}
            Save &amp; publish
          </Button>
        </>
      ) : (
        <Button type="submit" form={`${id}-form`} size="sm" disabled={saving}>
          {spinner}
          Save as draft
        </Button>
      )
    ) : (
      <>
        {canQr ? (
          <Button type="button" size="sm" variant={dirty ? "outline" : "default"} onClick={() => setQrOpen(true)}>
            <QrCode aria-hidden className="size-4" />
            QR card
          </Button>
        ) : null}
        {canEdit ? (
          <Button type="submit" form={`${id}-form`} size="sm" variant={dirty ? "default" : "outline"} disabled={saving || archived || !dirty}>
            {spinner}
            Save
          </Button>
        ) : null}
      </>
    );

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 px-4 py-4 pb-[calc(5rem+var(--admin-tab-bar,0px)+env(safe-area-inset-bottom))] sm:px-6 sm:pb-6" data-coupon-editor="">
      <ButtonLink href={listHref} variant="ghost" size="sm" className="-ml-2">
        <ArrowLeft aria-hidden className="size-4" />
        Coupons
      </ButtonLink>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className={cn("min-w-0 break-all text-3xl tracking-tight text-foreground", detail ? "font-mono font-semibold" : "font-serif")}>{detail ? detail.code : "New coupon"}</h2>
        {state ? <StatusBadge {...COUPON_STATE[state]} /> : null}
        {detail ? <span className="rounded-md border border-border px-1.5 py-0.5 font-mono text-xs font-semibold text-muted-foreground">v{detail.currentVersion}</span> : null}
        <div className="ms-auto hidden items-center gap-2 sm:flex">
          {saveHint ? (
            <span className="me-1 text-xs text-muted-foreground" aria-live="polite">
              {saveHint}
            </span>
          ) : null}
          {headerActions()}
        </div>
      </div>

      <div className="mt-3">
        <NoticeBar notice={notice} onClose={clear} />
        {retryPublish && detail?.status === "draft" && (canPublish ? (
          <Button type="button" variant="outline" size="sm" disabled={saving || statusBusy} onClick={() => void changeStatus("active")}>
            Retry publishing saved draft
          </Button>
        ) : <p className="text-sm text-muted-foreground">Publishing this saved draft requires publish access.</p>)}
      </div>
      {archived ? (
        <Callout className="mt-3" title="This coupon is archived">
          It can’t be used or edited. Its versions stay for reports.
        </Callout>
      ) : null}

      <div className="mt-4 grid items-start gap-4">
        <form
          id={`${id}-form`}
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save(!detail && canPublish ? "publish" : "save");
          }}
          className="grid min-w-0 gap-4"
        >
          <Card className="p-5 sm:p-6">
          <fieldset disabled={disabled} className="grid min-w-0 gap-6">
            <legend className="sr-only">Coupon</legend>
            <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
              <div className="grid content-start gap-2">
                <Label htmlFor={`${id}-code`}>Code</Label>
                {codeLocked ? (
                  <div className="flex h-10 items-center gap-2 rounded-lg border border-dashed border-border bg-muted/50 px-3 text-muted-foreground">
                    <Lock aria-hidden className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-foreground">{detail?.code}</span>
                    <span className="text-xs font-semibold">Locked</span>
                  </div>
                ) : (
                  <Input
                    {...field("code")}
                    value={form.code}
                    onChange={(event) => set("code", event.target.value.toUpperCase().replace(/\s+/g, "-"))}
                    placeholder="e.g. SUMMER15"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="h-11 pointer-coarse:h-12 font-mono font-semibold tracking-wide placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-muted-foreground"
                  />
                )}
                {codeLocked ? (
                  <FieldHint id={`${id}-code-hint`}>
                    Used {detail?.used} {detail?.used === 1 ? "time" : "times"}, so the code can’t change.
                  </FieldHint>
                ) : (
                  err("code")
                )}
              </div>
              <div className="grid content-start gap-2">
                <Label htmlFor={`${id}-value`}>Discount</Label>
                <div className="flex items-start gap-2">
                <Input
                  {...field("value")}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={form.kind === "percent" ? "e.g. 20" : "e.g. 500"}
                  value={discountText}
                  onChange={(event) => {
                    setDiscountText(event.target.value);
                    setForm((current) => ({ ...current, ...discountFromText(current.kind === "percent" && event.target.value.trim() && !/[%฿]/.test(event.target.value) ? `${event.target.value}%` : event.target.value, current.kind) }));
                  }}
                  className="money h-11 pointer-coarse:h-12 min-w-0 font-semibold placeholder:font-normal placeholder:text-muted-foreground"
                />
                <ToggleGroup variant="segmented" tone="subtle" value={form.kind} onValueChange={(kind: CouponForm["kind"]) => { set("kind", kind); setDiscountText(kind === "percent" && form.value ? `${form.value}%` : form.value); }} aria-label="Discount unit" className="shrink-0">
                  <ToggleGroupItem value="percent" aria-label="Percent" className="group-data-[variant=segmented]/toggle:h-10 pointer-coarse:group-data-[variant=segmented]/toggle:h-10">%</ToggleGroupItem><ToggleGroupItem value="fixed" aria-label="Baht" className="group-data-[variant=segmented]/toggle:h-10 pointer-coarse:group-data-[variant=segmented]/toggle:h-10">฿</ToggleGroupItem>
                </ToggleGroup>
                </div>
                {shown("value") ? err("value") : discountEcho(form, properties) ? (
                  <FieldHint id={`${id}-value-hint`}>{discountEcho(form, properties)}</FieldHint>
                ) : null}
              </div>
            </div>

            <CouponScopeFields
              id={id}
              form={form}
              properties={properties}
              expanded={expanded}
              showItems={showItems}
              showBranches={showBranches}
              branchChoices={branchChoices}
              savedLimits={savedLimits}
              onRemoveLimits={() => setForm((current) => ({ ...current, items: ["service"], allBranches: true, branches: [] }))}
              set={set}
              shown={shown}
              err={err}
            />

            <CouponMoreRules
              id={id}
              form={form}
              rules={rules}
              detail={detail}
              liveCampaigns={liveCampaigns}
              moreOpen={moreOpen}
              onMoreOpenChange={setMoreOpen}
              disabled={disabled}
              set={set}
              field={field}
              shown={shown}
              err={err}
            />
          </fieldset>
          </Card>
        </form>

        <aside className="grid min-w-0 gap-4" aria-label="Summary, status, test and history">
          {validDiscount ? <CouponSummaryCard id={id} rules={rules} code={code} state={state} detail={detail} villaName={villaName} branchCount={branchCount} /> : null}

          {canPublish && detail ? (
            <CouponStatusCard id={id} detail={detail} dirty={dirty} statusBusy={statusBusy} onChangeStatus={(status) => void changeStatus(status)} />
          ) : null}

          {detail ? quotePanel : (
            <Disclosure label="Test a quote" lazy="first-open" onOpenChange={(open) => { if (open) onQuoteOpen?.(); }}>
              {quotePanel}
            </Disclosure>
          )}

          {detail ? <CouponLedger code={detail.code} redemptions={detail.redemptions} /> : null}

          {detail ? refusals?.(detail._id) : null}

          {detail ? <CouponVersionsCard id={id} detail={detail} /> : null}

          {detail ? <CouponLinksCard id={id} detail={detail} canQr={Boolean(canQr)} /> : null}

          {detail && history ? <Card className="px-4 [&>details]:border-t-0">{history(detail._id)}</Card> : null}
        </aside>
      </div>

      <StickyActionBar position="fixed" data-admin-bottom-bar="sm" className="flex-nowrap gap-2 sm:hidden">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          <span className={cn("block text-pretty text-[13px] text-foreground", !validDiscount && code && "truncate font-mono text-sm font-semibold")}>{validDiscount ? `${benefitLabel(rules.benefit)} · ${summaryScope}` : code || "Add a code and discount"}</span>
          {saveHint ? <span aria-hidden>{saveHint}</span> : null}
        </p>
        {headerActions()}
      </StickyActionBar>

      {detail && canQr ? (
        <CouponQrDialog
          open={qrOpen}
          onClose={() => setQrOpen(false)}
          coupon={detail}
          campaigns={campaigns}
          properties={properties}
          origin={origin}
          brand={brand}
          today={today}
          actions={actions}
          canCreateCampaign={access.capabilities.draft}
        />
      ) : null}
    </div>
  );
}
