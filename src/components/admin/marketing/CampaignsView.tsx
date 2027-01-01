import type { Href } from "@/platform/href";
import type { Id } from "convex/_generated/dataModel";
import { Archive, ChevronRight, CircleStop, MapPin, Megaphone, Pause, Pencil, Play, Plus, ReceiptText, Send, Undo2 } from "lucide-react";
import Link from "@/platform/link";
import { useId, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Row } from "@/components/ui/layout/row";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Toast, useToast } from "@/components/ui/toast";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "../StatusBadge";
import { EmptyState, SearchBox, SkeletonRows } from "../admin-bulk";
import {
  CouponChip,
  EditorClash,
  EditorSheet,
  FieldError,
  FirstRunEmpty,
  FieldHint,
  NoticeBar,
  NumberField,
  RowMenu,
  SheetForm,
  SlugChip,
  countTabs,
  useConfirmedChange,
  useEditorForm,
  useEditorSheet,
  useNotice,
  type RowAction,
} from "./MarketingBits";
import { canEditMarketing, useMarketingAccess } from "./MarketingAccess";
import { CreateSheetForm, type CreateMode } from "./CreateSheetForm";
import { PartialResults, ResultsCell, ResultsHeading, resultsHref, type ListResultsState } from "./ListResults";
import { SpendDialog, type SpendDialogProps } from "./SpendDialog";
import { parseWhole, wholeText } from "./coupon-form";
import { formatDateRange, formatMoney } from "@/shared/format";
import { CAMPAIGN_STATUS, COUPON_STATE, LINK_STATUS, benefitLabel, countLabel, couponState } from "./marketing-format";
import { errorText } from "@/shared/format/errors";
import type { CampaignOption, CampaignRow, CampaignStatus, CampaignTab, CouponRow, LinkRow, MarketingActions } from "./types";

const PRESETS = [
  { name: "Facebook · Always on", source: "facebook", medium: "social" },
  { name: "Google Maps · Profile", source: "google", medium: "organic" },
  { name: "Instagram · Always on", source: "instagram", medium: "social" },
  { name: "LINE · Rich menu", source: "line", medium: "messaging" },
] as const;

/** A preset's mark: the app's own brand mark where there is one, a map pin for Google Maps. */
function PresetMark({ source }: { source: string }) {
  if (source === "facebook" || source === "instagram" || source === "line") return <ContactAppBrandIcon app={source} className="size-4" iconClassName="size-3" />;
  return <MapPin aria-hidden className="size-4 text-muted-foreground" />;
}

const SOURCE_SUGGESTIONS = ["facebook", "instagram", "google", "line", "tiktok", "print", "email", "partner"];
const MEDIUM_SUGGESTIONS = ["social", "paid_social", "cpc", "organic", "messaging", "referral", "qr", "email", "affiliate"];

type CampaignsViewProps = {
  campaigns?: CampaignRow[];
  listing?: {
    options: CampaignOption[] | undefined;
    tab: CampaignTab;
    setTab: (tab: CampaignTab) => void;
    query: string;
    setQuery: (query: string) => void;
    page: number;
    pageCount: number;
    setPage: (page: number) => void;
  };
  editor?: ComponentType<CampaignEditorProps & { refreshCampaign: boolean }>;
  links?: LinkRow[];
  coupons?: CouponRow[];
  today: string;
  linksHref: Href;
  couponHref: (couponId: Id<"coupons">) => Href;
  actions: Pick<MarketingActions, "saveCampaign" | "setCampaignStatus">;
  /** Renders the change history of a saved record (MarketingScreens passes RecordHistoryPanel). */
  history?: (campaignId: Id<"marketingCampaigns">) => ReactNode;
  /** Renders a saved campaign's Spend section (MarketingScreens passes CampaignSpendSection). */
  spend?: (campaign: CampaignRow) => ReactNode;
  /** Bookings and net per campaign over the last 30 days (`undefined` while loading, `null` if it failed). */
  results?: ListResultsState;
  /** Saves spend from a row's "Add spend"; left out, the menu doesn't offer it. */
  onSaveSpend?: SpendDialogProps["onSave"];
};

/** The status changes a campaign can make from where it is. */
function nextStatuses(status: CampaignStatus): { status: CampaignStatus; label: string; icon: typeof Play; destructive?: boolean }[] {
  switch (status) {
    case "draft":
      return [{ status: "active", label: "Start", icon: Send }];
    case "active":
      return [
        { status: "paused", label: "Pause", icon: Pause },
        { status: "ended", label: "End", icon: CircleStop, destructive: true },
      ];
    case "paused":
      return [
        { status: "active", label: "Resume", icon: Play },
        { status: "ended", label: "End", icon: CircleStop, destructive: true },
      ];
    case "ended":
      return [{ status: "archived", label: "Archive", icon: Archive }];
    case "archived":
      return [{ status: "ended", label: "Unarchive", icon: Undo2 }];
  }
}

const STATUS_COPY: Record<CampaignStatus, (name: string) => { title: string; description: string; done: string }> = {
  active: (name) => ({ title: `Start “${name}”?`, description: "Its links and coupons count towards it from now on.", done: `${name} is active` }),
  paused: (name) => ({
    title: `Pause “${name}”?`,
    description: "Its links keep working. Reporting continues, so you can resume later.",
    done: `${name} is paused`,
  }),
  ended: (name) => ({ title: `End “${name}”?`, description: "Reports and history stay. Archive it when you no longer need it in the list.", done: `${name} has ended` }),
  archived: (name) => ({ title: `Archive “${name}”?`, description: "It leaves the list. Its reports stay.", done: `${name} is archived` }),
  draft: (name) => ({ title: name, description: "", done: name }),
};

export function CampaignsView({ campaigns, listing, editor: Editor = CampaignEditor, links, coupons, today, linksHref, couponHref, actions, history, spend, results, onSaveSpend }: CampaignsViewProps) {
  const access = useMarketingAccess();
  const { notice, show, clear } = useNotice();
  const toast = useToast();
  const { pending, run } = useConfirmedChange<Id<"marketingCampaigns">>(show);
  const sheet = useEditorSheet<{ campaign?: CampaignRow; preset?: (typeof PRESETS)[number] }>();
  const [spendFor, setSpendFor] = useState<CampaignRow | null>(null);
  const [switching, setSwitching] = useState<Id<"marketingCampaigns"> | null>(null);
  // Set at once, before the disabled buttons render: a double tap starts one change, not two.
  const inFlight = useRef(false);
  const editing = sheet.editing;
  const [localTab, setLocalTab] = useState<CampaignTab>("all");
  const [localQuery, setLocalQuery] = useState("");
  const { tab, setTab, query, setQuery } = listing ?? { tab: localTab, setTab: setLocalTab, query: localQuery, setQuery: setLocalQuery };
  const options = listing ? listing.options : campaigns;
  const all = options ?? [];
  const liveCampaign = campaigns?.find((row) => row._id === editing?.campaign?._id);
  const selectedCampaign = liveCampaign ?? editing?.campaign;
  const selectedOption = all.find((row) => row._id === selectedCampaign?._id);
  const visible = all.filter((campaign) => campaign.status !== "archived");
  const archivedCount = all.length - visible.length;
  const q = query.trim().toLowerCase();
  const shown = listing ? campaigns ?? [] : (campaigns ?? [])
    .filter((campaign) => (tab === "all" ? campaign.status !== "archived" : campaign.status === tab))
    .filter((campaign) => !q || [campaign.name, campaign.source, campaign.medium, campaign.notes ?? ""].join(" ").toLowerCase().includes(q));
  const count = (status: CampaignStatus) => all.filter((campaign) => campaign.status === status).length;
  const tabs: { value: CampaignTab; label: string; n: number }[] = [
    { value: "all", label: "Current", n: visible.length },
    { value: "active", label: "Active", n: count("active") },
    { value: "draft", label: "Draft", n: count("draft") },
    { value: "paused", label: "Paused", n: count("paused") },
    { value: "ended", label: "Ended", n: count("ended") },
    ...(archivedCount || tab === "archived" ? [{ value: "archived" as const, label: "Archived", n: archivedCount }] : []),
  ];

  const openNew = (preset?: (typeof PRESETS)[number]) => { if (access.capabilities.draft) sheet.open({ preset }); };
  const openEdit = (campaign: CampaignRow) => sheet.open({ campaign });

  /** Undo puts back the status the campaign had, only while this change is still its latest. */
  function offerUndo(campaign: CampaignRow, done: string, back: CampaignStatus, changedAt: number | undefined, failed: string) {
    clear();
    toast.show(done, { label: "Undo", run: async () => {
      try {
        await actions.setCampaignStatus({ campaignId: campaign._id, status: back, ...(changedAt !== undefined && { expectedUpdatedAt: changedAt }) });
      } catch (error) {
        throw new Error(errorText(error, failed));
      }
    } });
  }

  async function changeStatus(campaign: CampaignRow, status: CampaignStatus, destructive = false) {
    if (!access.capabilities.publish) return;
    const copy = STATUS_COPY[status](campaign.name);
    // Start, Pause and Resume go straight through with Undo; End, Archive and Unarchive still ask.
    const quick = status === "active" || (status === "paused" && campaign.status === "active");
    if (quick) {
      if (inFlight.current) return;
      inFlight.current = true;
      setSwitching(campaign._id);
      try {
        const changedAt = await actions.setCampaignStatus({ campaignId: campaign._id, status, expectedUpdatedAt: campaign.updatedAt });
        offerUndo(campaign, copy.done, campaign.status, changedAt ?? undefined, campaign.status === "draft" ? "Couldn’t undo. Pause the campaign instead." : "Couldn’t undo that.");
      } catch (error) {
        show(errorText(error, "Couldn’t change the campaign."), "danger");
      } finally {
        inFlight.current = false;
        setSwitching(null);
      }
      return;
    }
    await run(
      campaign._id,
      { title: copy.title, description: copy.description, confirmLabel: status === "ended" ? "End campaign" : "Confirm", destructive },
      () => actions.setCampaignStatus({ campaignId: campaign._id, status }),
      copy.done,
      "Couldn’t change the campaign.",
    );
  }

  /** After the New campaign form: a campaign created and started offers Undo (back to draft). */
  function created(message: string, made?: CampaignCreated) {
    if (!made?.started) {
      show(message);
      return;
    }
    clear();
    toast.show(`${made.name} started`, { label: "Undo", run: async () => {
      try {
        await actions.setCampaignStatus({ campaignId: made.campaignId, status: "draft" });
      } catch (error) {
        throw new Error(errorText(error, "Couldn’t undo. Pause the campaign instead."));
      }
    } });
  }

  const busy = (campaign: CampaignRow) => pending === campaign._id || switching === campaign._id;
  const menu = (campaign: CampaignRow): RowAction[] => [
    { label: canEditMarketing(access, campaign) ? "Edit" : "View details", icon: Pencil, onSelect: () => openEdit(campaign) },
    ...(access.capabilities.spend && onSaveSpend && campaign.status !== "archived" ? [{ label: "Add spend", icon: ReceiptText, onSelect: () => setSpendFor(campaign) }] : []),
    ...(access.capabilities.publish ? nextStatuses(campaign.status) : []).map(({ status, label, icon, destructive }) => ({
      label,
      icon,
      destructive,
      disabled: busy(campaign),
      onSelect: () => void changeStatus(campaign, status, destructive),
    })),
  ];

  const dates = (campaign: CampaignRow) => (campaign.startsOn || campaign.endsOn ? formatDateRange(campaign.startsOn, campaign.endsOn) : "Ongoing");
  const sourceMedium = (campaign: CampaignRow) => `${campaign.source} · ${campaign.medium}`;

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl px-4 py-4 sm:px-6 max-sm:px-0">
      <Toast {...toast} />
      <section className="min-w-0 border border-border bg-card max-sm:border-x-0 max-sm:bg-transparent">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <p className="hidden min-w-60 flex-1 items-center gap-1 text-sm text-muted-foreground sm:flex">
            One campaign per push: its links, coupons and spend.
            <InfoTip label="About campaigns">It also sets the source and medium its visits report as.</InfoTip>
          </p>
          {all.length ? (
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
              {/* The search keeps its 14rem minimum: on phones the status and New wrap under it, on one row. */}
              <SearchBox value={query} onChange={setQuery} label="Search campaigns" className="max-sm:[&_input]:h-11" />
              <div className="min-w-30 flex-1 sm:hidden">
                <Select value={tab} onValueChange={(value) => {
                  const selected = tabs.find((option) => option.value === value);
                  if (selected) setTab(selected.value);
                }}>
                  <SelectTrigger className="h-11 w-full" aria-label="Campaign status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {tabs.map((option) => <SelectItem key={option.value} value={option.value}>
                      {option.label} ({option.n})
                    </SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {access.capabilities.draft ? <Button size="sm" onClick={() => openNew()} className="max-sm:me-auto max-sm:min-h-11">
                <Plus aria-hidden className="size-4" />
                {/* "New" on phones, so it fits beside the status select at 360; the name stays "New campaign". */}
                New<span className="max-sm:sr-only"> campaign</span>
              </Button> : null}
            </div>
          ) : null}
        </div>
        <NoticeBar notice={notice} onClose={clear} />

        {options === undefined ? (
          <SkeletonRows label="Loading campaigns" />
        ) : all.length === 0 ? (
          <FirstRunEmpty
            icon={Megaphone}
            title="No campaigns yet"
            description="A campaign groups the links and coupons for one push, like “Facebook · November escape”, so you can see what it brought in."
          >
            {access.capabilities.draft ? <Button size="sm" onClick={() => openNew()}>
              <Plus aria-hidden className="size-4" />
              New campaign
            </Button> : null}
            {access.capabilities.draft ? <div className="mt-4 grid justify-items-center gap-2">
              <p className="admin-eyebrow">Or start with an always-on one</p>
              <div className="flex flex-wrap justify-center gap-2">
                {PRESETS.map((preset) => (
                  <Button key={preset.name} type="button" size="sm" variant="ghost" onClick={() => openNew(preset)}>
                    {preset.name}
                  </Button>
                ))}
              </div>
            </div> : <p className="text-sm text-muted-foreground">A manager or marketer can create a campaign.</p>}
          </FirstRunEmpty>
        ) : (
          <>
            <div className="hidden px-4 pt-3 sm:block">
              <SegmentedTabs
                label="Campaign status"
                controls="marketing-campaigns-list"
                value={tab}
                onValueChange={setTab}
                tabs={countTabs(tabs)}
              />
            </div>
            <div id="marketing-campaigns-list">
              {campaigns === undefined ? (
                <SkeletonRows label="Loading campaigns" />
              ) : shown.length === 0 ? (
                <EmptyState
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                    {q && <Button type="button" size="sm" variant="ghost" onClick={() => setQuery("")}>Clear search</Button>}
                    {(tab !== "all" || !q) && <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setTab("all");
                        setQuery("");
                      }}
                    >
                      Show current campaigns
                    </Button>}
                    </div>
                  }
                >
                  {q ? `No campaigns match “${query.trim()}”.` : tab === "all" ? "Only archived campaigns left." : `No ${CAMPAIGN_STATUS[tab].label.toLowerCase()} campaigns.`}
                </EmptyState>
              ) : (
                <>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-sm">
                      <thead className="admin-eyebrow border-b border-border bg-muted/40">
                        <tr>
                          <th scope="col" className="px-4 py-3">
                            Campaign
                          </th>
                          <th scope="col" className="px-4 py-3">
                            Dates
                          </th>
                          <th scope="col" className="px-4 py-3">
                            Status
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            Links
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            Coupons
                          </th>
                          <th scope="col" className="hidden px-4 py-3 text-right lg:table-cell">
                            Budget
                          </th>
                          {/* With Bookings · Net · 30 d the tablet table has room for one count less: Opens, like Budget, from lg (rows keep it). */}
                          <th scope="col" className="hidden px-4 py-3 text-right lg:table-cell">
                            Opens
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            <ResultsHeading results={results} className="justify-end" />
                          </th>
                          <th scope="col" className="py-3 pe-3">
                            <span className="sr-only">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((campaign) => (
                          <tr key={campaign._id} className="border-b border-border align-top last:border-b-0 hover:bg-muted/30">
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => openEdit(campaign)}
                                className="rounded text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {campaign.name}
                              </button>
                              <span className="block font-mono text-xs text-muted-foreground">{sourceMedium(campaign)}</span>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{dates(campaign)}</td>
                            <td className="px-4 py-3">
                              <StatusBadge {...CAMPAIGN_STATUS[campaign.status]} />
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums">{countLabel(campaign.linkCount, campaign.countsCapped)}</td>
                            <td className="px-4 py-3 text-right tabular-nums">{countLabel(campaign.couponCount, campaign.countsCapped)}</td>
                            <td className="hidden whitespace-nowrap px-4 py-3 text-right tabular-nums lg:table-cell">
                              {campaign.budget !== undefined ? formatMoney(campaign.budget) : <span className="text-muted-foreground">—</span>}
                            </td>
                            <td className="hidden px-4 py-3 text-right font-semibold tabular-nums lg:table-cell">{countLabel(campaign.opens, campaign.countsCapped)}</td>
                            <td className="px-4 py-2 text-right">
                              <ResultsCell results={results} kind="campaign" id={campaign._id} name={campaign.name} today={today} />
                            </td>
                            <td className="py-2 pe-3 text-right">
                              <RowMenu label={`Actions for ${campaign.name}`} actions={menu(campaign)} className="size-9" />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PartialResults results={results} className="flex border-b border-border px-4 py-2 md:hidden" />
                  <ul className="divide-y divide-border md:hidden">
                    {shown.map((campaign) => (
                      <Row
                        key={campaign._id}
                        onClick={() => openEdit(campaign)}
                        title={<span className="font-semibold text-foreground">{campaign.name}</span>}
                        subtitle={<span className="block font-mono">{sourceMedium(campaign)}</span>}
                        meta={<StatusBadge {...CAMPAIGN_STATUS[campaign.status]} />}
                        trailing={<RowMenu label={`Actions for ${campaign.name}`} actions={menu(campaign)} />}
                        body={<>
                          <span className="text-xs text-muted-foreground">{dates(campaign)}</span>
                          <span className="grid grid-cols-3 gap-2 py-1 text-xs">
                            <span>
                              <span className="block text-muted-foreground">Links</span>
                              <span className="font-semibold tabular-nums text-foreground">{countLabel(campaign.linkCount, campaign.countsCapped)}</span>
                            </span>
                            <span>
                              <span className="block text-muted-foreground">Coupons</span>
                              <span className="font-semibold tabular-nums text-foreground">{countLabel(campaign.couponCount, campaign.countsCapped)}</span>
                            </span>
                            <span>
                              <span className="block text-muted-foreground">Opens</span>
                              <span className="font-semibold tabular-nums text-foreground">{countLabel(campaign.opens, campaign.countsCapped)}</span>
                            </span>
                          </span>
                        </>}
                        // A link of its own: controls sit above the row's tap target, the body doesn't.
                        controls={
                          <span className="flex items-center gap-2 text-xs text-muted-foreground">
                            Bookings · Net · 30 d
                            <ResultsCell results={results} kind="campaign" id={campaign._id} name={campaign.name} today={today} align="start" className="ms-auto" />
                          </span>
                        }
                      />
                    ))}
                  </ul>
                </>
              )}
            </div>
            {listing && listing.pageCount > 1 ? (
              <nav aria-label="Campaign pages" className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-3">
                <span className="text-sm text-muted-foreground" aria-live="polite">Page {listing.page + 1} of {listing.pageCount}</span>
                <Button type="button" size="sm" variant="ghost" disabled={listing.page === 0} onClick={() => listing.setPage(listing.page - 1)}>Previous</Button>
                <Button type="button" size="sm" variant="ghost" disabled={listing.page + 1 === listing.pageCount} onClick={() => listing.setPage(listing.page + 1)}>Next</Button>
              </nav>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>Opens count visits to its short links, bots excluded.</span>
              {access.capabilities.sales ? <Link href={resultsHref("campaign", today)} className="inline-flex min-h-9 items-center gap-0.5 font-semibold text-foreground underline-offset-2 hover:underline">
                Results by campaign
                <ChevronRight aria-hidden className="size-3.5" />
              </Link> : null}
            </div>
          </>
        )}
      </section>

      <EditorSheet
        open={editing !== null}
        onClose={() => void sheet.close()}
        header={
          <>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle>{selectedOption?.name ?? selectedCampaign?.name ?? "New campaign"}</SheetTitle>
              {selectedCampaign ? <StatusBadge {...CAMPAIGN_STATUS[selectedOption?.status ?? selectedCampaign.status]} /> : null}
            </div>
            <SheetDescription>{editing?.campaign ? "Edit the details, or change its status." : access.capabilities.publish ? "Start it now, or save a draft." : "It starts as a draft."}</SheetDescription>
          </>
        }
      >
        {editing ? (
          <Editor
            key={editing.key}
            campaign={selectedCampaign}
            refreshCampaign={selectedCampaign !== undefined && liveCampaign === undefined}
            preset={editing.preset}
            campaigns={all}
            links={links}
            coupons={coupons}
            today={today}
            linksHref={linksHref}
            couponHref={couponHref}
            pending={pending !== null || switching !== null}
            actions={actions}
            history={history}
            spend={spend}
            onStatus={changeStatus}
            onDone={(message, made) => {
              sheet.done();
              created(message, made);
            }}
            onCancel={() => void sheet.close()}
            onDirtyChange={sheet.setDirty}
          />
        ) : null}
      </EditorSheet>
      {onSaveSpend ? (
        <SpendDialog
          open={spendFor !== null}
          onOpenChange={(open) => {
            if (!open) setSpendFor(null);
          }}
          campaigns={spendFor ? [{ id: spendFor._id, name: spendFor.name }] : []}
          defaults={spendFor ? { campaignId: spendFor._id } : undefined}
          onSave={async (draft) => {
            await onSaveSpend(draft);
            show(`Added spend to ${spendFor?.name ?? "the campaign"}`);
          }}
        />
      ) : null}
    </div>
  );
}

type Form = { name: string; source: string; medium: string; startsOn: string; endsOn: string; budget: string; notes: string };
const FORM_LABELS: Record<keyof Form, string> = { name: "Name", source: "Source", medium: "Medium", startsOn: "Starts", endsOn: "Ends", budget: "Budget (฿)", notes: "Notes" };

/** What the list needs after a new campaign is saved, to say so and offer Undo. */
export type CampaignCreated = { campaignId: Id<"marketingCampaigns">; name: string; started: boolean };

type CampaignEditorProps = {
  campaign?: CampaignRow;
  preset?: (typeof PRESETS)[number];
  campaigns: CampaignOption[];
  links?: LinkRow[];
  coupons?: CouponRow[];
  today: string;
  linksHref: Href;
  couponHref: (couponId: Id<"coupons">) => Href;
  pending: boolean;
  actions: CampaignsViewProps["actions"];
  history?: CampaignsViewProps["history"];
  spend?: CampaignsViewProps["spend"];
  onStatus: (campaign: CampaignRow, status: CampaignStatus, destructive?: boolean) => Promise<void>;
  /** After a save. A new campaign also reports what was made, so the list can offer Undo. */
  onDone: (message: string, created?: CampaignCreated) => void;
  onCancel: () => void;
  /** Reports unsaved edits, so the sheet can ask before closing. */
  onDirtyChange?: (dirty: boolean) => void;
};

export function CampaignEditor({
  campaign,
  preset,
  campaigns,
  links,
  coupons,
  today,
  linksHref,
  couponHref,
  pending,
  actions,
  history,
  spend,
  onStatus,
  onDone,
  onCancel,
  onDirtyChange,
}: CampaignEditorProps) {
  const access = useMarketingAccess();
  const canEdit = canEditMarketing(access, campaign);
  const id = useId();
  const [mode, setMode] = useState<CreateMode>("draft");
  const editor = useEditorForm<Form>(
    () => ({
      name: campaign?.name ?? preset?.name ?? "",
      source: campaign?.source ?? preset?.source ?? "",
      medium: campaign?.medium ?? preset?.medium ?? "",
      startsOn: campaign?.startsOn ?? "",
      endsOn: campaign?.endsOn ?? "",
      budget: wholeText(campaign?.budget === undefined ? undefined : campaign.budget / 100),
      notes: campaign?.notes ?? "",
    }),
    onDirtyChange,
    campaign && { version: campaign.updatedAt },
  );
  const { form, set, submitted, saving, saveError, submit } = editor;

  const typedBudget = parseWhole(form.budget);
  const budget = typedBudget === undefined ? undefined : typedBudget * 100;
  const duplicate = campaigns.some((other) => other._id !== campaign?._id && other.name.trim().toLowerCase() === form.name.trim().toLowerCase());
  const errors = {
    name: !form.name.trim() ? "Give the campaign a name" : duplicate ? "Another campaign already has this name" : "",
    source: form.source.trim() ? "" : "Add the source, e.g. facebook",
    medium: form.medium.trim() ? "" : "Add the medium, e.g. social",
    endsOn: form.startsOn && form.endsOn && form.endsOn < form.startsOn ? "End on or after the start date" : "",
    budget: budget !== undefined && Number.isNaN(budget) ? "Use a whole number of baht" : "",
  };
  const firstError = (Object.keys(errors) as (keyof typeof errors)[]).find((key) => errors[key]);
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "");

  const save = (event: FormEvent, how: CreateMode = "draft") => {
    setMode(how);
    const start = !campaign && how === "live";
    return submit(event, firstError && `${id}-${firstError}`, async () => {
      if (!canEdit) return;
      const name = form.name.trim();
      const campaignId = await actions.saveCampaign({
        campaignId: campaign?._id,
        name: form.name.trim(),
        source: form.source.trim().toLowerCase(),
        medium: form.medium.trim().toLowerCase(),
        startsOn: form.startsOn || undefined,
        endsOn: form.endsOn || undefined,
        ...(access.capabilities.spend ? { budget: budget === undefined || Number.isNaN(budget) ? undefined : budget } : {}),
        notes: form.notes.trim() || undefined,
        ...(start ? { start: true } : {}),
        ...(campaign ? { expectedUpdatedAt: editor.version } : {}),
      });
      onDone(campaign ? `Saved ${name}` : start ? `${name} started` : `Created ${name} as a draft`, campaign ? undefined : { campaignId, name, started: start });
    }, "Couldn’t save the campaign.");
  };
  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    set("name", preset.name);
    set("source", preset.source);
    set("medium", preset.medium);
  };

  const campaignLinks = campaign ? (links ?? []).filter((link) => link.campaignId === campaign._id) : [];
  const campaignCoupons = campaign ? (coupons ?? []).filter((coupon) => coupon.campaignId === campaign._id) : [];
  const field = (key: keyof typeof errors) => ({
    id: `${id}-${key}`,
    "aria-invalid": shown(key) ? true : undefined,
    "aria-describedby": `${id}-${key}-error ${id}-${key}-hint`,
  });

  const fields = (
    <>
      {!canEdit ? <p className="text-sm text-muted-foreground">Read-only. {access.capabilities.draft ? "Your role can edit drafts only." : "Your role can inspect campaign details."}</p> : null}
      {canEdit ? <EditorClash editor={editor} labels={FORM_LABELS} /> : null}
      <fieldset disabled={!canEdit} className="grid min-w-0 gap-6">
      {!campaign && canEdit ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium text-foreground">Start from</p>
          <div role="group" aria-label="Presets" className="flex flex-wrap gap-2">
            {PRESETS.map((item) => (
              <Button
                key={item.name}
                type="button"
                size="sm"
                variant="ghost"
                aria-pressed={form.name === item.name && form.source === item.source && form.medium === item.medium}
                onClick={() => applyPreset(item)}
                className="aria-pressed:bg-muted max-sm:min-h-11"
              >
                <PresetMark source={item.source} />
                {item.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {campaign ? (
        <div className="flex flex-wrap gap-2">
          {(access.capabilities.publish ? nextStatuses(campaign.status) : []).map(({ status, label, icon: Icon, destructive }) => (
            <Button
              key={status}
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              className={destructive ? "text-destructive hover:bg-destructive/10" : "hover:bg-muted"}
              onClick={() => void onStatus(campaign, status, destructive)}
            >
              <Icon aria-hidden className="size-4" />
              {label}
            </Button>
          ))}
          {access.capabilities.sales ? <Link href={resultsHref("campaign", today, campaign._id)} className="ms-auto inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11">
            Results
            <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
          </Link> : null}
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input {...field("name")} value={form.name} onChange={(event) => set("name", event.target.value)} placeholder="e.g. Facebook · December getaway" autoComplete="off" />
        <FieldError id={`${id}-name-error`}>{shown("name")}</FieldError>
        <FieldHint id={`${id}-name-hint`}>Channel first, then the push. Staff see this name; guests never do.</FieldHint>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <Label htmlFor={`${id}-source`}>Source</Label>
          <Input {...field("source")} list={`${id}-sources`} value={form.source} onChange={(event) => set("source", event.target.value)} className="font-mono" autoCapitalize="none" autoComplete="off" spellCheck={false} />
          <datalist id={`${id}-sources`}>
            {SOURCE_SUGGESTIONS.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
          <FieldError id={`${id}-source-error`}>{shown("source")}</FieldError>
          <FieldHint id={`${id}-source-hint`}>Where visits come from, like facebook or google.</FieldHint>
        </div>
        <div className="grid content-start gap-2">
          <Label htmlFor={`${id}-medium`}>Medium</Label>
          <Input {...field("medium")} list={`${id}-mediums`} value={form.medium} onChange={(event) => set("medium", event.target.value)} className="font-mono" autoCapitalize="none" autoComplete="off" spellCheck={false} />
          <datalist id={`${id}-mediums`}>
            {MEDIUM_SUGGESTIONS.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
          <FieldError id={`${id}-medium-error`}>{shown("medium")}</FieldError>
          <FieldHint id={`${id}-medium-hint`}>How, like social, cpc or qr.</FieldHint>
        </div>
      </div>

      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-sm font-medium text-foreground">
          Dates <span className="font-normal text-muted-foreground">(optional)</span>
        </legend>
        <div className="grid grid-cols-2 gap-2">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-startsOn`} className="text-xs text-muted-foreground">
              Starts
            </Label>
            <DatePicker id={`${id}-startsOn`} value={form.startsOn} onValueChange={(value) => set("startsOn", value)} clearable placeholder="Any time" />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-endsOn`} className="text-xs text-muted-foreground">
              Ends
            </Label>
            <DatePicker
              id={`${id}-endsOn`}
              value={form.endsOn}
              onValueChange={(value) => set("endsOn", value)}
              min={form.startsOn || undefined}
              clearable
              placeholder="Ongoing"
              aria-invalid={shown("endsOn") ? true : undefined}
              aria-describedby={`${id}-endsOn-error`}
            />
          </div>
        </div>
        <FieldError id={`${id}-endsOn-error`}>{shown("endsOn")}</FieldError>
        <FieldHint>Leave both empty for an always-on campaign. Dates are in Asia/Bangkok time.</FieldHint>
      </fieldset>

      <div className="grid gap-2 sm:max-w-xs">
        <Label htmlFor={`${id}-budget`}>
          Budget <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <NumberField disabled={!access.capabilities.spend} {...field("budget")} prefix="฿" placeholder="Not set" value={form.budget} onChange={(event) => set("budget", event.target.value)} />
        <FieldError id={`${id}-budget-error`}>{shown("budget")}</FieldError>
        <FieldHint id={`${id}-budget-hint`}>{access.capabilities.spend ? "For ads and printing. Coupons have their own discount budget." : "Ask the owner to change the budget."}</FieldHint>
      </div>

      <div className="grid gap-2">
        <Label htmlFor={`${id}-notes`}>
          Notes <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea id={`${id}-notes`} rows={3} value={form.notes} onChange={(event) => set("notes", event.target.value)} placeholder="e.g. Boost runs until 15 Nov" />
      </div>

      </fieldset>
      {campaign ? (
        <>
          {spend?.(campaign)}
          <section aria-labelledby={`${id}-links`} className="grid gap-2">
            <div className="flex items-center gap-2">
              <h3 id={`${id}-links`} className="flex-1 text-base font-semibold text-foreground">
                Links <span className="text-sm font-normal tabular-nums text-muted-foreground">{countLabel(campaign.linkCount, campaign.countsCapped)}</span>
              </h3>
              <Link href={linksHref} className="text-xs font-semibold text-foreground underline-offset-2 hover:underline">
                Links & QR
              </Link>
            </div>
            {links === undefined ? (
              <p role="status" className="text-sm text-muted-foreground">Loading links…</p>
            ) : campaignLinks.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {campaignLinks.map((link) => (
                  <li key={link._id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                    <SlugChip path={link.shortUrlPath} />
                    <span className="min-w-0 flex-1 truncate text-foreground">{link.name}</span>
                    <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{link.opens.toLocaleString("en-US")} opens</span>
                    <StatusBadge {...LINK_STATUS[link.status]} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No links yet. Add one in Links & QR and pick this campaign.</p>
            )}
          </section>
          <section aria-labelledby={`${id}-coupons`} className="grid gap-2">
            <h3 id={`${id}-coupons`} className="text-base font-semibold text-foreground">
              Coupons <span className="text-sm font-normal tabular-nums text-muted-foreground">{countLabel(campaign.couponCount, campaign.countsCapped)}</span>
            </h3>
            {coupons === undefined ? (
              <p role="status" className="text-sm text-muted-foreground">Loading coupons…</p>
            ) : campaignCoupons.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {campaignCoupons.map((coupon) => {
                  const state = couponState(coupon, today);
                  return (
                    <li key={coupon._id}>
                      <Link
                        href={couponHref(coupon._id)}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <CouponChip code={coupon.code} dim={state !== "active"} />
                        <span className="min-w-0 flex-1 text-muted-foreground">{benefitLabel(coupon.rules.benefit)}</span>
                        <StatusBadge {...COUPON_STATE[state]} />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No coupon. Its links open with the direct offer only.</p>
            )}
          </section>
          {history?.(campaign._id)}
        </>
      ) : null}
    </>
  );

  if (!campaign && canEdit) {
    return (
      <CreateSheetForm
        onSubmit={(event, how) => void save(event, how)}
        onCancel={onCancel}
        saving={saving ? mode : null}
        error={saveError}
        liveLabel={access.capabilities.publish ? "Create & start" : undefined}
        liveIcon={<Play aria-hidden className="size-4" />}
      >
        {fields}
      </CreateSheetForm>
    );
  }
  return (
    <SheetForm readOnly={!canEdit} onSubmit={(event) => void save(event)} onCancel={onCancel} saving={saving} error={saveError} submitLabel="Save">
      {fields}
    </SheetForm>
  );
}
