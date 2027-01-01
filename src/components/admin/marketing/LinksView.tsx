import type { Id } from "convex/_generated/dataModel";
import { Archive, ChevronDown, CopyPlus, Link2, MapPin, Pause, Pencil, Play, Plus, QrCode, Send, TriangleAlert } from "lucide-react";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { type Href, withSearch } from "@/platform/href";
import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Toast, useToast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import { StatusBadge } from "../StatusBadge";
import { EmptyState, SearchBox } from "../admin-bulk";
import { canEditMarketing, useMarketingAccess } from "./MarketingAccess";
import { LinkEditor, type LinkCreated, type LinkPreset } from "./LinkEditor";
import { PartialResults, ResultsCell, ResultsHeading, type ListResultsState } from "./ListResults";
import { Callout, CopyButton, CouponChip, EditorSheet, NoticeBar, RowMenu, SlugChip, countTabs, useConfirmedChange, useEditorSheet, useNotice, type RowAction } from "./MarketingBits";
import { QrCardDialog } from "./QrCardDialog";
import { COUPON_STATE, LINK_STATUS, benefitLabel, couponState, destinationLabel, shortUrl } from "./marketing-format";
import { cn } from "@/lib/utils";
import type { CampaignOption, CouponRow, LinkRow, LinkStatus, MarketingActions, MarketingProperty } from "./types";

type Tab = "all" | LinkStatus;
const TABS: { value: Tab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "draft", label: "Draft" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
];

const QUICK_STARTS = [
  { name: "Facebook page", slug: "f", app: "facebook" },
  { name: "Google Maps", slug: "m", app: null },
  { name: "Instagram bio", slug: "ig", app: "instagram" },
  { name: "LINE official account", slug: "l", app: "line" },
] as const;

const ALL_CAMPAIGNS = "all";

type LinkFilters = { tab: Tab; query: string; campaignFilter: string; offerIssuesOnly: boolean };
const defaultFilters: LinkFilters = { tab: "all", query: "", campaignFilter: ALL_CAMPAIGNS, offerIssuesOnly: false };

export function readLinkFilters(params: URLSearchParams): LinkFilters {
  const campaign = params.get("campaign");
  return {
    tab: TABS.find((item) => item.value === params.get("status"))?.value ?? "all",
    query: (params.get("q") ?? "").slice(0, 120),
    campaignFilter: campaign && /^[a-z0-9]{32}$/.test(campaign) ? campaign : ALL_CAMPAIGNS,
    offerIssuesOnly: params.get("offerIssues") === "1",
  };
}

export function writeLinkFilters(filters: LinkFilters) {
  const params = new URLSearchParams();
  if (filters.tab !== "all") params.set("status", filters.tab);
  if (filters.query) params.set("q", filters.query.slice(0, 120));
  if (filters.campaignFilter !== ALL_CAMPAIGNS) params.set("campaign", filters.campaignFilter);
  if (filters.offerIssuesOnly) params.set("offerIssues", "1");
  return params;
}

type LinksViewProps = {
  /** `undefined` while loading. */
  links?: LinkRow[];
  filters?: LinkFilters;
  onFiltersChange?: (filters: LinkFilters) => void;
  campaigns?: (CampaignOption & { source?: string; medium?: string })[];
  coupons?: CouponRow[];
  properties?: MarketingProperty[];
  /** Site origin the short links live on, e.g. https://book.auralis.example. */
  origin: string;
  brand: string;
  /** YYYY-MM-DD in Asia/Bangkok. */
  today: string;
  campaignsHref: Href;
  /** `saveCampaign` lets the New link form make a campaign in place. */
  actions: Pick<MarketingActions, "saveLink" | "setLinkStatus" | "checkSlug"> & Partial<Pick<MarketingActions, "saveCampaign">>;
  /** Renders the change history of a saved record (MarketingScreens passes RecordHistoryPanel). */
  history?: (linkId: Id<"marketingLinks">) => ReactNode;
  /** Bookings and net per link over the last 30 days (`undefined` while loading, `null` if it failed). */
  results?: ListResultsState;
  /** Opens the New link sheet once (`?new=1`), then reports it so the address can drop the flag. */
  startNew?: boolean;
  onStartedNew?: () => void;
};

export function LinksView({ links, campaigns, coupons, properties, origin, brand, today, campaignsHref, actions, history, filters, onFiltersChange, results, startNew = false, onStartedNew }: LinksViewProps) {
  const access = useMarketingAccess();
  const router = useRouter();
  const canonicalPartnerLink = (link: LinkRow) => !!link.affiliateId && link.slug.startsWith("r/");
  const editable = (link: LinkRow) => canEditMarketing(access, link) && !canonicalPartnerLink(link) && (!link.affiliateId || access.capabilities.partners);
  const { notice, show, clear } = useNotice();
  const { pending, run } = useConfirmedChange<Id<"marketingLinks">>(show);
  const toast = useToast();
  const [switching, setSwitching] = useState<Id<"marketingLinks"> | null>(null);
  const sheet = useEditorSheet<{ link?: LinkRow; preset?: LinkPreset }>();
  const [localFilters, setLocalFilters] = useState(defaultFilters);
  const currentFilters = filters ?? localFilters;
  const { tab, query, offerIssuesOnly } = currentFilters;
  const campaignFilter = campaigns && !campaigns.some(item => item._id === currentFilters.campaignFilter)
    ? ALL_CAMPAIGNS : currentFilters.campaignFilter;
  const changeFilters = onFiltersChange ?? setLocalFilters;
  const setTab = (tab: Tab) => changeFilters({ ...currentFilters, campaignFilter, tab });
  const setQuery = (query: string) => changeFilters({ ...currentFilters, campaignFilter, query });
  const setCampaignFilter = (campaignFilter: string) => changeFilters({ ...currentFilters, campaignFilter });
  const setOfferIssuesOnly = (offerIssuesOnly: boolean) => changeFilters({ ...currentFilters, campaignFilter, offerIssuesOnly });
  // Which rows show their details (88).
  const [expanded, setExpanded] = useState<ReadonlySet<Id<"marketingLinks">>>(() => new Set());
  const toggleDetails = (id: Id<"marketingLinks">) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const detailsButton = (link: LinkRow, id: string) => (
    <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:size-11"
      aria-label={`Details for ${link.shortUrlPath}`} aria-expanded={expanded.has(link._id)} aria-controls={id} onClick={() => toggleDetails(link._id)}>
      <ChevronDown aria-hidden className={cn("size-4 transition-transform motion-reduce:transition-none", expanded.has(link._id) && "rotate-180")} />
    </Button>
  );
  const linkDetails = (link: LinkRow, id: string) => {
    const campaign = campaignOf(link);
    const coupon = couponOf(link);
    const fields: [string, ReactNode][] = [
      ["Campaign", link.campaignName],
      ["Source", campaign?.source !== undefined && campaign.medium !== undefined ? <span className="font-mono">{campaign.source} · {campaign.medium}</span> : null],
      ["Coupon", link.couponCode || coupon ? <CouponCell link={link} coupon={coupon} today={today} /> : null],
      ["Entry", <EntryLabel key="entry" link={link} />],
      ["Placement", link.placement],
      ["Status", <StatusNote key="note" link={link} />],
    ];
    const known = fields.filter(([name, value]) => value && (name !== "Status" || link.status !== "active"));
    return (
      <dl id={id} className="grid grid-cols-[minmax(4.5rem,max-content)_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 text-xs">
        {known.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    );
  };
  const [qrLink, setQrLink] = useState<LinkRow | null>(null);
  const qrTrigger = useRef<HTMLButtonElement>(null);

  const loading = links === undefined || campaigns === undefined || coupons === undefined || properties === undefined;
  const couponOf = (link: LinkRow) => coupons?.find((coupon) => coupon._id === link.couponId);
  const campaignOf = (link: LinkRow) => campaigns?.find((campaign) => campaign._id === link.campaignId);
  const villaName = (slug: string) => properties?.find((property) => property.slug === slug)?.name ?? slug;
  // Live links whose coupon guests can no longer use: the visit still works, the offer is gone.
  const offerIssue = (link: LinkRow) => {
    const coupon = couponOf(link);
    return link.status === "active" && coupon !== undefined && couponState(coupon, today) !== "active";
  };

  const all = links ?? [];
  const q = query.trim().toLowerCase();
  const shown = all
    .filter((link) => tab === "all" || link.status === tab)
    .filter((link) => campaignFilter === ALL_CAMPAIGNS || link.campaignId === campaignFilter)
    .filter((link) => !offerIssuesOnly || offerIssue(link))
    .filter((link) => !q || [link.slug, link.shortUrlPath, link.name, link.campaignName, link.couponCode ?? "", link.placement ?? ""].join(" ").toLowerCase().includes(q));
  const issues = all.filter(offerIssue);
  const filtered = tab !== "all" || q !== "" || campaignFilter !== ALL_CAMPAIGNS || offerIssuesOnly;

  function clearFilters() {
    changeFilters(defaultFilters);
  }

  const openNew = (preset?: LinkPreset) => { if (access.capabilities.draft) sheet.open({ preset }); };
  // `?new=1` (from Today, the command menu or a bookmark) opens the form once.
  const startedNew = useRef(false);
  useEffect(() => {
    if (!startNew || startedNew.current) return;
    startedNew.current = true;
    if (access.capabilities.draft) sheet.open({});
    onStartedNew?.();
  }, [startNew, access.capabilities.draft, sheet, onStartedNew]);
  const partnerHref = (link: LinkRow) => withSearch("/admin/marketing/affiliates", new URLSearchParams({ partner: link.affiliateId ?? "" }));
  const openEdit = (link: LinkRow) => { if (canonicalPartnerLink(link)) router.push(partnerHref(link)); else sheet.open({ link }); };
  function openQr(event: MouseEvent<HTMLButtonElement>, link: LinkRow) {
    qrTrigger.current = event.currentTarget;
    setQrLink(link);
  }
  // The open QR card follows the live row, so publishing from it unlocks the downloads.
  const qrCurrent = qrLink ? (all.find((link) => link._id === qrLink._id) ?? qrLink) : null;

  function changeStatus(link: LinkRow, status: LinkStatus) {
    if (!access.capabilities.publish || canonicalPartnerLink(link)) return Promise.resolve();
    const url = shortUrl(origin, link.shortUrlPath).display;
    const destination = destinationLabel(link.destination, villaName).toLowerCase();
    const copy: Record<LinkStatus, { title: string; description: string; confirmLabel: string; done: string; destructive?: boolean }> = {
      active: {
        title: link.status === "draft" ? `Publish ${link.shortUrlPath}?` : `Resume ${link.shortUrlPath}?`,
        description:
          link.status === "draft"
            ? `${url} goes live and starts counting opens. Its address can’t change after this.`
            : `${url} shows its offer again${link.couponCode ? ` (${link.couponCode})` : ""}.`,
        confirmLabel: link.status === "draft" ? "Publish" : "Resume",
        done: link.status === "draft" ? `Published ${link.shortUrlPath}` : `Resumed ${link.shortUrlPath}`,
      },
      paused: {
        title: `Pause ${link.shortUrlPath}?`,
        description: `The link keeps working and opens ${destination}, without the offer. Resume it any time.`,
        confirmLabel: "Pause link",
        done: `Paused ${link.shortUrlPath}`,
      },
      archived: {
        title: `Archive ${link.shortUrlPath}?`,
        description: `It leaves the list and can’t be edited. The link still opens ${destination}, without the offer. Results stay.`,
        confirmLabel: "Archive link",
        done: `Archived ${link.shortUrlPath}`,
        destructive: true,
      },
      draft: { title: "", description: "", confirmLabel: "", done: "" },
    };
    const text = copy[status];
    // Pause and Resume go straight through with Undo; Publish and Archive still ask first.
    if ((status === "paused" && link.status === "active") || (status === "active" && link.status === "paused")) return switchStatus(link, status, text.done);
    return run(
      link._id,
      { title: text.title, description: text.description, confirmLabel: text.confirmLabel, destructive: text.destructive },
      () => actions.setLinkStatus({ linkId: link._id, status }),
      text.done,
      "Couldn’t change the link.",
    );
  }

  async function switchStatus(link: LinkRow, status: "active" | "paused", done: string) {
    const back = link.status;
    setSwitching(link._id);
    try {
      await actions.setLinkStatus({ linkId: link._id, status, expectedStatus: back });
      clear();
      toast.show(done, {
        label: "Undo",
        run: async () => {
          try {
            // Only while it is still as this change left it: never over a later archive or pause.
            await actions.setLinkStatus({ linkId: link._id, status: back, expectedStatus: status });
          } catch (error) {
            throw new Error(errorText(error, "Couldn’t undo that."));
          }
        },
      });
    } catch (error) {
      show(errorText(error, "Couldn’t change the link."), "danger");
    } finally {
      setSwitching(null);
    }
  }

  /**
   * After the New link form: a link made live says so and offers Undo (back to draft). When Create &
   * copy also started the campaign made in the form, the same Undo puts the campaign back too.
   */
  function created(message: string, made?: LinkCreated) {
    if (!made?.live) {
      show(message);
      return;
    }
    clear();
    const live = made.campaignStarted ? "Link and campaign live" : "Link live";
    toast.show(`${live} · ${made.copied ? "Copied" : "Copy it from the list"}`, {
      label: "Undo",
      run: async () => {
        try {
          await actions.setLinkStatus({ linkId: made.linkId, status: "draft", expectedStatus: "active" });
        } catch (error) {
          throw new Error(errorText(error, "Couldn’t undo. Pause the link instead."));
        }
      },
    });
  }

  /** A draft has nothing to copy yet; a publisher can publish it from the row. */
  const publishFirst = access.capabilities.publish ? (link: LinkRow) => void changeStatus(link, "active") : undefined;

  function rowActions(link: LinkRow): RowAction[] {
    const busy = pending === link._id || switching === link._id;
    const list: RowAction[] = [];
    if (canonicalPartnerLink(link)) {
      list.push({ label: access.capabilities.partners ? "Manage partner" : "View partner", icon: Pencil, onSelect: () => openEdit(link) });
      return list;
    }
    if (link.status !== "archived") list.push({ label: editable(link) ? "Edit" : "View details", icon: Pencil, onSelect: () => openEdit(link) });
    if (access.capabilities.draft) list.push({ label: link.affiliateId && !access.capabilities.partners ? "Duplicate without partner" : "Duplicate", icon: CopyPlus, onSelect: () => openNew({ from: link }) });
    if (access.capabilities.publish && link.status === "draft") list.push({ label: "Publish", icon: Send, onSelect: () => void changeStatus(link, "active"), disabled: busy });
    if (access.capabilities.publish && link.status === "active") list.push({ label: "Pause", icon: Pause, onSelect: () => void changeStatus(link, "paused"), disabled: busy });
    if (access.capabilities.publish && link.status === "paused") list.push({ label: "Resume", icon: Play, onSelect: () => void changeStatus(link, "active"), disabled: busy });
    if (access.capabilities.publish && link.status !== "archived") list.push({ label: "Archive", icon: Archive, onSelect: () => void changeStatus(link, "archived"), destructive: true, disabled: busy });
    return list;
  }

  const counts = (value: Tab) => (value === "all" ? all.length : all.filter((link) => link.status === value).length);

  const { editing } = sheet;
  const savedLink = editing?.link && all.find(link => link._id === editing.link?._id);
  const editorSheet = (
    <EditorSheet
      open={editing !== null}
      onClose={() => void sheet.close()}
      wide
      header={
        <>
          <SheetTitle>{editing?.link ? `${editable(editing.link) ? "Edit" : "View"} ${editing.link.shortUrlPath}` : "New link"}</SheetTitle>
          <SheetDescription>
            {editing?.link ? "Changes apply to everyone who opens the link from now on." : "It starts counting opens as soon as it’s live."}
          </SheetDescription>
          {savedLink && savedLink.status !== "archived" && savedLink.status !== "draft" ? (
            <div role="group" aria-label="Published link" className="mt-2 flex flex-wrap gap-2">
              <CopyButton text={shortUrl(origin, savedLink.shortUrlPath).full} label="Copy published link" showLabel variant="ghost" className="min-h-11" />
              <Button type="button" variant="ghost" className="min-h-11" onClick={(event) => openQr(event, savedLink)}>
                <QrCode aria-hidden className="size-4" /> QR card
              </Button>
            </div>
          ) : null}
        </>
      }
    >
      {editing && links && campaigns && coupons && properties ? (
        <LinkEditor
          key={editing.key}
          link={savedLink ?? editing.link}
          preset={editing.preset}
          links={all}
          campaigns={campaigns}
          coupons={coupons}
          properties={properties}
          origin={origin}
          today={today}
          campaignsHref={campaignsHref}
          actions={actions}
          history={history}
          onDone={(message, made) => {
            sheet.done();
            created(message, made);
          }}
          onCancel={() => void sheet.close()}
          onDirtyChange={sheet.setDirty}
          onDuplicate={(link) => openNew({ from: link })}
        />
      ) : null}
    </EditorSheet>
  );

  if (!loading && all.length === 0) {
    return (
      <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-4 px-4 py-4 sm:px-6">
        <NoticeBar notice={notice} onClose={clear} />
        <Toast {...toast} />
        <FirstRun onNew={openNew} canDraft={access.capabilities.draft} />
        {editorSheet}
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-4 px-4 py-4 sm:px-6">
      <Toast {...toast} />
      <div className="flex flex-wrap items-center gap-3">
        <p className="hidden min-w-60 flex-1 items-center gap-1 text-sm text-muted-foreground sm:flex">
          One link per place you share.
          <InfoTip label="About short links">
            Each link records where guests came from and can suggest a coupon. Live links never change address, so printed QR codes keep working.
          </InfoTip>
        </p>
        {access.capabilities.draft ? <Button size="sm" onClick={() => openNew()} className="max-sm:min-h-11">
          <Plus aria-hidden className="size-4" />
          New link
        </Button> : null}
      </div>

      {issues.length > 0 && !offerIssuesOnly ? (
        <Callout
          tone="warning"
          role="alert"
          title={`${issues.length === 1 ? "1 live link suggests" : `${issues.length} live links suggest`} an offer guests can’t use`}
          action={
            <Button type="button" size="sm" variant="ghost" onClick={() => setOfferIssuesOnly(true)}>
              Show {issues.length === 1 ? "it" : `the ${issues.length} links`}
            </Button>
          }
        >
          {issues.map((link) => link.shortUrlPath).join(", ")} open as usual, but the coupon isn’t live, so guests see no discount. Attach a new
          coupon or pause {issues.length === 1 ? "it" : "them"}.
        </Callout>
      ) : null}

      <div className="grid min-w-0 gap-3">
        <SegmentedTabs
          label="Link status"
          controls="marketing-links-list"
          value={tab}
          onValueChange={setTab}
          tabs={countTabs(TABS.map(({ value, label }) => ({ value, label, n: loading ? undefined : counts(value) })))}
        />
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,7.75rem)] items-center gap-2 sm:flex sm:flex-wrap">
          <SearchBox value={query} onChange={setQuery} label="Search links, campaigns, codes" placeholder="Search links" className="max-sm:min-w-0 max-sm:[&_input]:min-h-11" />
          <Select value={campaignFilter} onValueChange={setCampaignFilter}>
            <SelectTrigger className="h-9 w-full min-w-0 rounded-lg max-sm:min-h-11 sm:w-56" aria-label="Campaign">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CAMPAIGNS}>All campaigns</SelectItem>
              {(campaigns ?? []).map((campaign) => (
                <SelectItem key={campaign._id} value={campaign._id}>
                  {campaign.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {offerIssuesOnly ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => setOfferIssuesOnly(false)}>
              Show all links
            </Button>
          ) : null}
          <p role="status" className="col-span-full w-full text-xs text-muted-foreground sm:ms-auto sm:w-auto">
            {loading ? "Loading links…" : shown.length === all.length ? `${all.length} links` : `${shown.length} of ${all.length} links`}
          </p>
        </div>
      </div>

      <section id="marketing-links-list" aria-label="Links" aria-busy={loading} className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-sm max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none">
        <NoticeBar notice={notice} onClose={clear} />
        {loading ? (
          <LinksSkeleton />
        ) : shown.length === 0 ? (
          <EmptyState
            action={
              filtered ? (
                <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : null
            }
          >
            No links match these filters.
          </EmptyState>
        ) : (
          <>
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-sm">
                <thead className="admin-eyebrow border-b border-border bg-muted/40">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      Link
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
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
                  {shown.map((link) => {
                    const url = shortUrl(origin, link.shortUrlPath);
                    const detailsId = `link-row-${link._id}`;
                    return (
                      <Fragment key={link._id}>
                      <tr className="border-b border-border align-top transition-colors last:border-b-0 hover:bg-muted/30">
                        <td className="px-4 py-3">
                          <div className="flex items-start gap-3">
                            <SlugChip path={link.shortUrlPath} />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={(event) => (link.status === "archived" ? openQr(event, link) : openEdit(link))}
                                className="max-w-full rounded-sm text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {link.name}
                              </button>
                              {link.status !== "active" ? <StatusBadge {...LINK_STATUS[link.status]} className="ms-2" /> : null}
                              {canonicalPartnerLink(link) ? <Link href={partnerHref(link)} className="block text-xs font-semibold underline underline-offset-2">{access.capabilities.partners ? "Manage partner" : "View partner"}</Link> : null}
                              <div className="flex min-w-0 items-center gap-0.5">
                                <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">{url.display}</span>
                                {link.status === "draft" ? (
                                  <PublishFirst link={link} onPublish={publishFirst} className="ms-1.5" />
                                ) : (
                                  <CopyButton text={url.full} label={`Copy ${url.display}`} className="size-7 [&_svg]:size-3.5" />
                                )}
                              </div>
                              {offerIssue(link) ? <OfferGone coupon={couponOf(link)!} today={today} /> : null}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums text-foreground">{link.opens.toLocaleString("en-US")}</td>
                        <td className="px-4 py-2 text-right">
                          <ResultsCell results={results} kind="link" id={link._id} name={link.shortUrlPath} today={today} />
                        </td>
                        <td className="py-2.5 pe-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {link.status !== "archived" ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-9 text-muted-foreground hover:text-foreground"
                                aria-label={`QR offer card for ${link.shortUrlPath}`}
                                title="QR offer card"
                                onClick={(event) => openQr(event, link)}
                              >
                                <QrCode aria-hidden className="size-4" />
                              </Button>
                            ) : null}
                            <RowMenu label={`More actions for ${link.shortUrlPath}`} actions={rowActions(link)} className="size-9" />
                            {detailsButton(link, detailsId)}
                          </div>
                        </td>
                      </tr>
                      {expanded.has(link._id) ? (
                        <tr className="border-b border-border last:border-b-0"><td colSpan={4} className="px-4 py-3">{linkDetails(link, detailsId)}</td></tr>
                      ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <PartialResults results={results} className="flex border-b border-border px-4 py-2 lg:hidden" />
            <ul className="divide-y divide-border md:grid md:grid-cols-2 md:gap-x-6 md:divide-y-0 md:px-4 lg:hidden">
              {shown.map((link) => {
                const url = shortUrl(origin, link.shortUrlPath);
                const detailsId = `link-card-${link._id}`;
                return (
                  <li key={link._id} className="grid min-w-0 grid-cols-1 content-start gap-3 p-4 max-md:px-4 md:border-b md:border-border md:px-0">
                    {/* With very large text the name takes a line of its own instead of one letter at a time. */}
                    <div className="flex flex-wrap items-start gap-3">
                      <SlugChip path={link.shortUrlPath} large />
                      <div className="min-w-24 flex-1">
                        {link.status === "archived" ? <p className="font-medium text-foreground">{link.name}</p> : (
                          <button type="button" className="min-h-11 max-w-full text-start font-medium text-foreground hover:underline" onClick={() => openEdit(link)}>{link.name}</button>
                        )}
                        {canonicalPartnerLink(link) ? <Link href={partnerHref(link)} className="text-xs font-semibold underline underline-offset-2">{access.capabilities.partners ? "Manage partner" : "View partner"}</Link> : null}
                        <p className="break-all font-mono text-xs text-muted-foreground">{url.display}</p>
                      </div>
                      {link.status !== "active" ? <StatusBadge {...LINK_STATUS[link.status]} /> : null}
                      {detailsButton(link, detailsId)}
                    </div>
                    {expanded.has(link._id) ? linkDetails(link, detailsId) : null}
                    {offerIssue(link) ? <OfferGone coupon={couponOf(link)!} today={today} /> : null}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      <span>
                        <span className="font-semibold tabular-nums text-foreground">{link.opens.toLocaleString("en-US")}</span>{" "}
                        <span className="text-muted-foreground">opens</span>
                      </span>
                      <span className="ms-auto inline-flex items-center gap-2 text-xs text-muted-foreground">
                        30 d
                        <ResultsCell results={results} kind="link" id={link._id} name={link.shortUrlPath} today={today} />
                      </span>
                    </div>
                    <div className="flex gap-1">
                      {link.status === "draft" ? (
                        <PublishFirst link={link} onPublish={publishFirst} button className="flex-1" />
                      ) : (
                        <CopyButton text={url.full} label={`Copy ${url.display}`} showLabel variant="ghost" className="flex-1 hover:bg-muted" />
                      )}
                      {link.status !== "archived" ? (
                        <Button type="button" variant="ghost" className="flex-1 hover:bg-muted" onClick={(event) => openQr(event, link)}>
                          <QrCode aria-hidden className="size-4" />
                          QR card
                        </Button>
                      ) : null}
                      <RowMenu label={`More actions for ${link.shortUrlPath}`} actions={rowActions(link)} className="hover:bg-muted" />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {loading ? null : (
          <p className="flex items-center gap-1 border-t border-border px-4 py-3 text-xs text-muted-foreground">
            Opens count every visit, bots excluded.
            <InfoTip label="About opens">
              A link reports where it was placed, not where it travelled: a Facebook link pasted into LINE still counts as Facebook.
            </InfoTip>
          </p>
        )}
      </section>

      {editorSheet}
      <QrCardDialog
        link={qrCurrent}
        coupons={coupons ?? []}
        properties={properties ?? []}
        origin={origin}
        brand={brand}
        today={today}
        onClose={() => setQrLink(null)}
        onCloseAutoFocus={(event) => {
          if (!qrTrigger.current?.isConnected) return;
          event.preventDefault();
          qrTrigger.current.focus();
        }}
        onPublish={(link) => void changeStatus(link, "active")}
      />
    </div>
  );
}


/** A live link whose coupon guests can't use: said on the row itself, never folded away. */
function OfferGone({ coupon, today }: { coupon: CouponRow; today: string }) {
  const state = couponState(coupon, today);
  return (
    <p className="mt-1 flex items-start gap-1 text-xs font-medium text-amber-800 dark:text-amber-300">
      <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{coupon.code}: {COUPON_STATE[state].label}, guests see no discount</span>
    </p>
  );
}

function CouponCell({ link, coupon, today }: { link: LinkRow; coupon?: CouponRow; today: string }) {
  const code = coupon?.code ?? link.couponCode ?? "";
  const state = coupon ? couponState(coupon, today) : null;
  const live = state === "active";
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <CouponChip code={code} dim={!live} />
      {coupon && live ? <p className="text-xs text-muted-foreground">{benefitLabel(coupon.rules.benefit)}</p> : null}
      {state && !live ? (
        link.status === "active" ? (
          <p className="flex items-start gap-1 text-xs font-medium text-amber-800 dark:text-amber-300">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {COUPON_STATE[state].label}, guests see no discount
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{COUPON_STATE[state].label}</p>
        )
      ) : null}
    </div>
  );
}

/** In place of Copy on a draft row: there is no live address to share yet. */
function PublishFirst({ link, onPublish, button = false, className }: { link: LinkRow; onPublish?: (link: LinkRow) => void; button?: boolean; className?: string }) {
  if (!onPublish) return <span className={cn("whitespace-nowrap text-xs text-muted-foreground", button && "inline-flex min-h-11 items-center justify-center rounded-lg border border-dashed border-border text-sm", className)}>Publish first</span>;
  if (button) {
    return (
      <Button type="button" variant="ghost" className={cn("hover:bg-muted", className)} onClick={() => onPublish(link)}>
        <Send aria-hidden className="size-4" />
        Publish<span className="sr-only"> {link.shortUrlPath}</span> first
      </Button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onPublish(link)}
      className={cn("whitespace-nowrap rounded-sm text-xs font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      Publish<span className="sr-only"> {link.shortUrlPath}</span> first
    </button>
  );
}

function EntryLabel({ link }: { link: LinkRow }) {
  const Icon = link.entry === "qr" ? QrCode : Link2;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
      <Icon aria-hidden className="size-4 text-muted-foreground" />
      {link.entry === "qr" ? "QR card" : "Link"}
    </span>
  );
}

function StatusNote({ link }: { link: LinkRow }) {
  return link.status === "paused" ? "Opens without the offer" : link.status === "draft" ? "Not live yet" : link.status === "archived" ? "Kept for reports" : null;
}

function LinksSkeleton() {
  return (
    <div role="status" className="divide-y divide-border">
      <span className="sr-only">Loading links</span>
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-4 py-4">
          <Skeleton className="h-8 w-11 rounded-md" />
          <div className="grid flex-1 gap-1.5">
            <Skeleton className="h-4 w-40 max-w-full" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </div>
          <Skeleton className="hidden h-4 w-24 sm:block" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function FirstRun({ onNew, canDraft }: { onNew: (preset?: LinkPreset) => void; canDraft: boolean }) {
  return (
    <section aria-labelledby="links-first-run" className="rounded-xl border border-border bg-card shadow-sm">
      <div className="mx-auto grid max-w-2xl justify-items-center gap-5 px-5 py-10 text-center sm:px-8 sm:py-14">
        <span className="flex size-12 items-center justify-center rounded-full bg-gold/15 text-gold-text">
          <QrCode aria-hidden className="size-6" />
        </span>
        <div className="grid gap-2">
          <h2 id="links-first-run" className="text-lg font-semibold leading-tight text-foreground">
            {canDraft ? "Make your first short link" : "No short links yet"}
          </h2>
        </div>
        {canDraft ? <><div className="grid w-full gap-2 text-left sm:grid-cols-2" aria-label="Quick start">
          {QUICK_STARTS.map(({ name, slug, app }) => (
            <button
              key={slug}
              type="button"
              onClick={() => onNew({ name, slug })}
              className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                {app ? <ContactAppBrandIcon app={app} /> : <MapPin aria-hidden className="size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">{name}</span>
              </span>
              <span className="font-mono text-xs font-semibold text-foreground">/{slug}</span>
            </button>
          ))}
        </div>
        <Button type="button" onClick={() => onNew()}>
          <Plus aria-hidden className="size-4" />
          New link
        </Button></> : <p className="text-sm text-muted-foreground">A manager or marketer can create short links.</p>}
      </div>
    </section>
  );
}
