import type { Href } from "@/platform/href";
import type { Id } from "convex/_generated/dataModel";
import { BedDouble, CalendarDays, ChevronDown, CircleCheck, Copy, Flower2, Home, Link2, Lock, MessageCircle, QrCode, Sparkles } from "lucide-react";
import Link from "@/platform/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { locales } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { ExpandableContent } from "@/components/ui/expandable";
import { InfoTip } from "@/components/ui/info-tip";
import { Input, InputGroup } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "../StatusBadge";
import { cn } from "@/lib/utils";
import { canEditMarketing, useMarketingAccess } from "./MarketingAccess";
import { CampaignPicker } from "./CampaignPicker";
import { CreateSheetForm, type CreateMode } from "./CreateSheetForm";
import { Callout, ChoiceGroup, CopyButton, CouponChip, EditorClash, FactList, FieldError, FieldHint, SheetForm, useEditorForm } from "./MarketingBits";
import { copyWhenSaved, defaultCampaignId, fallbackSlug, freeSlug, guessChannel, rememberCampaign, rememberedCampaign, settleWithin, slugFromName } from "./link-quick";
import { reservedMarketingSlugs } from "convex/shared/marketingSlugs";
import {
  COUPON_STATE,
  DESTINATION_KINDS,
  DESTINATION_LABELS,
  LINK_STATUS,
  benefitLabel,
  couponRulesLine,
  couponState,
  destinationLabel,
  localeLabel,
  normalizeSlugInput,
  shortUrl,
  slugCheckMessage,
} from "./marketing-format";
import { errorText, refusalData } from "@/shared/format/errors";
import type { CampaignOption, CouponRow, LinkDestination, LinkEntry, LinkRow, MarketingActions, MarketingProperty, SlugCheck } from "./types";

/** Starting values for a new link: a quick-start preset or a duplicate. */
export type LinkPreset = { name?: string; slug?: string; placement?: string; from?: LinkRow };

/** What the list needs after a new link is saved, to say so and offer Undo. */
export type LinkCreated = {
  linkId: Id<"marketingLinks">;
  path: string;
  url: string;
  live: boolean;
  copied: boolean;
  /** Create & copy also started the campaign made in the form; Undo of the link puts it back too. */
  campaignStarted: boolean;
};

type Form = {
  name: string;
  slug: string;
  /** Until the slug is typed by hand, it follows the name. */
  slugTyped: boolean;
  campaignId: string;
  placement: string;
  destKind: LinkDestination["kind"];
  villa: string;
  locale: string;
  couponId: string;
  entry: LinkEntry;
};

const FORM_LABELS: Partial<Record<keyof Form, string>> = {
  name: "Name", slug: "Short link", campaignId: "Campaign", placement: "Placement", destKind: "Opens",
  villa: "Villa", locale: "Language", couponId: "Coupon", entry: "Type",
};

const AUTO_LOCALE = "auto";
const NO_COUPON = "none";
const ANY_VILLA = "any";

const DEST_ICONS = { home: Home, booking: CalendarDays, villa: BedDouble, experiences: Sparkles, services: Flower2, chat: MessageCircle } as const;

/** What a campaign made from this form reports as when the link's name doesn't say. */
const OTHER_CHANNEL = { source: "other", medium: "referral" };

/**
 * The slug a name gives, moved past any that `taken` reports: "Instagram bio" → instagram-bio, or
 * instagram-bio-2 when that one is used. A name with no Latin letters gets `spare`.
 */
function slugForName(name: string, spare: string, taken: (slug: string) => boolean): string {
  const base = slugFromName(name) || (name.trim() ? spare : "");
  return base ? freeSlug(base, taken) : "";
}

function initialForm(link: LinkRow | undefined, preset: LinkPreset | undefined, campaigns: readonly CampaignOption[], links: readonly LinkRow[], spare: string): Form {
  const source = link ?? preset?.from;
  const destination = source?.destination;
  const name = link?.name ?? (preset?.from ? `${preset.from.name} (copy)` : (preset?.name ?? ""));
  const typed = link?.slug ?? preset?.slug;
  const used = (slug: string) => reservedMarketingSlugs.has(slug) || links.some((other) => other.slug === slug);
  return {
    name,
    slug: typed ?? slugForName(name, spare, used),
    slugTyped: typed !== undefined,
    campaignId: source?.campaignId ?? defaultCampaignId(campaigns, rememberedCampaign(), links),
    placement: source?.placement ?? preset?.placement ?? "",
    destKind: destination?.kind ?? "booking",
    villa: destination && (destination.kind === "villa" || destination.kind === "booking") ? (destination.propertySlug ?? "") : "",
    locale: source?.locale ?? AUTO_LOCALE,
    couponId: source?.couponId ?? NO_COUPON,
    entry: source?.entry ?? "link",
  };
}

function destinationOf(form: Form): LinkDestination {
  if (form.destKind === "villa") return { kind: "villa", propertySlug: form.villa };
  if (form.destKind === "booking") return form.villa ? { kind: "booking", propertySlug: form.villa } : { kind: "booking" };
  return { kind: form.destKind };
}

type SlugState = { status: "idle" } | { status: "checking"; slug: string } | { status: "done"; check: SlugCheck } | { status: "error"; message: string };

type SlugAnswer = Extract<SlugState, { status: "done" | "error" }>;

/** Live slug check: debounced, and an answer for an older value never overwrites a newer one. */
function useSlugCheck(slug: string, linkId: Id<"marketingLinks"> | undefined, skip: boolean, checkSlug: MarketingActions["checkSlug"], attempt: number): SlugState {
  // Keep checkSlug stable between renders; callers memoize the backend methods.
  const [answer, setAnswer] = useState<SlugAnswer | null>(null);

  // Any input change starts a fresh check, so drop the previous answer.
  const [checked, setChecked] = useState({ slug, linkId, skip, checkSlug, attempt });
  if (checked.slug !== slug || checked.linkId !== linkId || checked.skip !== skip || checked.checkSlug !== checkSlug || checked.attempt !== attempt) {
    setChecked({ slug, linkId, skip, checkSlug, attempt });
    setAnswer(null);
  }

  useEffect(() => {
    if (skip || !slug) return;
    let active = true;
    const timer = window.setTimeout(() => {
      checkSlug({ slug, linkId }).then(
        (check) => {
          if (active) setAnswer({ status: "done", check });
        },
        (error: unknown) => {
          if (active) setAnswer({ status: "error", message: errorText(error, "Couldn’t check this link. Try again.") });
        },
      );
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [slug, linkId, skip, checkSlug, attempt]);

  if (skip) return { status: "idle" };
  if (!slug) return { status: "done", check: { ok: false, slug, reason: "empty" } };
  return answer ?? { status: "checking", slug };
}

export function LinkEditor({
  link,
  preset,
  links,
  campaigns,
  coupons,
  properties,
  origin,
  today,
  campaignsHref,
  actions,
  history,
  onDone,
  onCancel,
  onDirtyChange,
  onDuplicate,
}: {
  link?: LinkRow;
  preset?: LinkPreset;
  links: LinkRow[];
  campaigns: CampaignOption[];
  coupons: CouponRow[];
  properties: MarketingProperty[];
  origin: string;
  today: string;
  campaignsHref: Href;
  /** `saveCampaign` adds "+ New campaign" to the campaign picker. */
  actions: Pick<MarketingActions, "saveLink" | "checkSlug"> & Partial<Pick<MarketingActions, "saveCampaign">>;
  history?: (linkId: Id<"marketingLinks">) => ReactNode;
  /** After a save. A new link also reports what was made, so the list can offer Undo. */
  onDone: (message: string, created?: LinkCreated) => void;
  onCancel: () => void;
  /** Reports unsaved edits, so the sheet can ask before closing. */
  onDirtyChange?: (dirty: boolean) => void;
  onDuplicate: (link: LinkRow) => void;
}) {
  const access = useMarketingAccess();
  const canonicalPartnerLink = !!link?.affiliateId && link.slug.startsWith("r/");
  const canEdit = canEditMarketing(access, link) && !canonicalPartnerLink && (!link?.affiliateId || access.capabilities.partners);
  const affiliateId = access.capabilities.partners ? (link?.affiliateId ?? preset?.from?.affiliateId) : undefined;
  const id = useId();
  // A name with no Latin letters (say, Thai) still gets a short slug, made once per form.
  const [spare] = useState(() => fallbackSlug());
  const editor = useEditorForm<Form>(() => initialForm(link, preset, campaigns, links, spare), onDirtyChange, link && { version: link.updatedAt });
  const { form, set, submitted, saving, saveError, submit } = editor;
  const [more, setMore] = useState(false);
  const focusOnOpen = useRef<string | null>(null);
  const [mode, setMode] = useState<CreateMode>("draft");
  // Slugs the server reported taken or reserved, so a slug that follows the name moves on past them.
  const [clashes, setClashes] = useState<ReadonlySet<string>>(() => new Set());
  const slugTaken = (slug: string, known: ReadonlySet<string> = clashes) =>
    known.has(slug) || reservedMarketingSlugs.has(slug) || links.some((other) => other.slug === slug && other._id !== link?._id);
  const rename = (name: string) => {
    set("name", name);
    if (!form.slugTyped) set("slug", slugForName(name, spare, slugTaken));
  };
  const editSlug = (slug: string) => {
    set("slug", slug);
    set("slugTyped", true);
  };
  /** Opens "More" and moves focus to a field inside it once it is there. */
  const reveal = (fieldId: string) => {
    if (more) document.getElementById(fieldId)?.focus();
    else {
      focusOnOpen.current = fieldId;
      setMore(true);
    }
  };

  // Once a link is live its address is printed and shared, so it can't change.
  const slugLocked = link !== undefined && link.status !== "draft";
  const unchangedSlug = link !== undefined && form.slug === link.slug;
  const [slugAttempt, setSlugAttempt] = useState(0);
  // The server's answer on save (a slug taken since the check, say), by the slug field until it changes.
  const [slugRefused, setSlugRefused] = useState<{ slug: string; message: string } | null>(null);
  const slugState = useSlugCheck(form.slug, link?._id, !canEdit || slugLocked || unchangedSlug, actions.checkSlug, slugAttempt);
  // A slug that follows the name and turns out used (say, by a link this list doesn't show) takes the next number.
  if (
    !form.slugTyped &&
    slugState.status === "done" &&
    !slugState.check.ok &&
    (slugState.check.reason === "taken" || slugState.check.reason === "reserved") &&
    slugState.check.slug === form.slug &&
    !clashes.has(form.slug)
  ) {
    const known = new Set(clashes).add(form.slug);
    setClashes(known);
    set("slug", slugForName(form.name, spare, (slug) => slugTaken(slug, known)));
  }
  const refused = slugRefused && slugRefused.slug === form.slug ? slugRefused.message : null;
  const slugOk = !refused && (slugLocked || unchangedSlug || (slugState.status === "done" && slugState.check.ok));
  const takenBy = (slug: string) => links.find((other) => other.slug === slug && other._id !== link?._id)?.name;
  const slugMessage =
    refused ??
    (slugState.status === "done" ? slugCheckMessage(slugState.check, takenBy(slugState.check.slug)) : slugState.status === "error" ? slugState.message : null);

  const liveCampaigns = campaigns.filter((campaign) => campaign.status !== "archived" || campaign._id === form.campaignId);
  const usableCoupons = coupons.filter((coupon) => coupon.status !== "archived" || coupon._id === form.couponId);
  const coupon = coupons.find((item) => item._id === form.couponId);
  const villaName = (slug: string) => properties.find((property) => property.slug === slug)?.name ?? slug;
  const sayLink = (key: keyof Form, values: Form) => {
    if (key === "campaignId") return campaigns.find((item) => item._id === values.campaignId)?.name ?? "another campaign";
    if (key === "couponId") return coupons.find((item) => item._id === values.couponId)?.code ?? "no coupon";
    if (key === "villa") return values.villa ? villaName(values.villa) : "any villa";
    if (key === "locale") return values.locale === AUTO_LOCALE ? "guest’s language" : localeLabel(values.locale);
    if (key === "entry") return values.entry === "qr" ? "QR card" : "Digital link";
    if (key === "destKind") return DESTINATION_LABELS[values.destKind].label;
    return String(values[key]);
  };
  // Guests only see active villas; a link to any other villa can't go live (backend: villa_not_public).
  const villa = form.destKind === "villa" || form.destKind === "booking" ? properties.find((property) => property.slug === form.villa) : undefined;
  const villaHidden = villa !== undefined && villa.status !== "active";
  const url = shortUrl(origin, `/${form.slug || "…"}`);

  const errors = {
    name: form.name.trim() ? "" : "Give the link a name staff will recognise",
    // Only a known problem blocks; while the check is still running the server checks again on save.
    slug: !slugLocked && !unchangedSlug && (refused || (slugState.status === "done" && !slugState.check.ok)) ? (slugMessage ?? "Check the short link") : "",
    campaign: form.campaignId ? "" : "Choose a campaign",
    villa: form.destKind === "villa" && !form.villa ? "Choose the villa this link opens" : "",
  };
  const firstError = (Object.keys(errors) as (keyof typeof errors)[]).find((key) => errors[key]);
  const show = (key: keyof typeof errors) => (submitted ? errors[key] : "");

  const canCreateCampaign = access.capabilities.draft && actions.saveCampaign ? actions.saveCampaign : undefined;
  // A campaign made with "+ New campaign" in this form: Create & copy starts it with the link.
  const [madeHere, setMadeHere] = useState<string | null>(null);
  const createCampaign: MarketingActions["saveCampaign"] | undefined = canCreateCampaign
    ? async (args) => {
        const made = await canCreateCampaign(args);
        setMadeHere(made);
        return made;
      }
    : undefined;
  // Publishing needs the rights, and a villa guests can see.
  const canGoLive = !link && access.capabilities.publish && !villaHidden;
  const startsCampaign =
    canGoLive && madeHere !== null && form.campaignId === madeHere && (campaigns.find((campaign) => campaign._id === madeHere)?.status ?? "draft") === "draft";

  const save = (event: FormEvent, how: CreateMode = "draft") => {
    // The slug field lives under "More": open it first, then focus it.
    if (firstError === "slug") reveal(`${id}-slug`);
    setMode(how);
    const live = !link && how === "live";
    return submit(event, firstError && `${id}-${firstError}`, async () => {
      if (!canEdit) return;
      const saved = actions.saveLink({
        linkId: link?._id,
        slug: link && slugLocked ? link.slug : form.slug,
        name: form.name.trim(),
        campaignId: form.campaignId as Id<"marketingCampaigns">,
        placement: form.placement.trim() || undefined,
        destination: destinationOf(form),
        locale: form.locale === AUTO_LOCALE ? undefined : form.locale,
        couponId: form.couponId === NO_COUPON ? undefined : (form.couponId as Id<"coupons">),
        entry: form.entry,
        ...(affiliateId ? { affiliateId } : {}),
        ...(live ? { publish: true } : {}),
        ...(live && startsCampaign ? { startCampaign: true } : {}),
        ...(link ? { expectedUpdatedAt: editor.version } : {}),
      });
      // Started inside the click, so the browser lets it write once the save is done.
      const copying = live ? copyWhenSaved(url.full, saved) : null;
      let linkId: Id<"marketingLinks">;
      try {
        linkId = await saved;
      } catch (error) {
        const code = refusalData(error)?.code;
        if (typeof code === "string" && code.startsWith("slug_")) {
          // Taken since the check, say: the answer goes by the slug field, in "More".
          setSlugRefused({ slug: form.slug, message: errorText(error, "Choose another short link.") });
          reveal(`${id}-slug`);
          throw new Error("Choose another short link.", { cause: error });
        }
        throw error;
      }
      rememberCampaign(form.campaignId);
      // A browser that holds the write (say, behind a prompt) doesn't hold the form: Copy stays in the list.
      const copied = copying ? await settleWithin(copying, 2500, false) : false;
      onDone(
        link ? `Saved /${link.slug}` : live ? `/${form.slug} is live` : `Saved /${form.slug} as a draft`,
        link ? undefined : { linkId, path: `/${form.slug}`, url: url.full, live, copied, campaignStarted: live && startsCampaign },
      );
    }, "Couldn’t save the link.");
  };

  const couponLive = coupon ? couponState(coupon, today) : null;
  const moreSummary = [
    form.locale === AUTO_LOCALE ? "Guest’s language" : localeLabel(form.locale),
    coupon ? coupon.code : "No coupon",
    form.entry === "qr" ? "QR card" : "Digital link",
  ].join(" · ");

  const fields = (
    <>
      {!canEdit ? <p className="text-sm text-muted-foreground">Read-only. {canonicalPartnerLink || link?.affiliateId ? "Partner links are managed from Affiliates." : access.capabilities.draft ? "Your role can edit drafts only." : "Your role can inspect link details."}</p> : null}
      {preset?.from?.affiliateId && !access.capabilities.partners ? <p className="text-sm text-muted-foreground">This copy is an ordinary tracking link. Its partner association is not copied.</p> : null}
      {canEdit ? <EditorClash editor={editor} labels={FORM_LABELS} say={sayLink} /> : null}
      <fieldset disabled={!canEdit} className="grid min-w-0 gap-5">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={form.name}
          onChange={(event) => rename(event.target.value)}
          placeholder="e.g. Facebook · November post"
          autoComplete="off"
          aria-invalid={show("name") ? true : undefined}
          aria-describedby={`${id}-name-error ${id}-slug-line`}
        />
        <FieldError id={`${id}-name-error`}>{show("name")}</FieldError>
        <div id={`${id}-slug-line`} aria-live="polite" className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {slugLocked && link ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <Lock aria-hidden className="size-3.5 shrink-0" />
              <span className="break-all font-mono text-foreground">{shortUrl(origin, link.shortUrlPath).display}</span>
              <span>· Locked</span>
            </span>
          ) : (
            <>
              <span className="min-w-0 break-all font-mono text-foreground">{url.display}</span>
              <SlugStatus state={slugState} ok={slugOk} unchanged={unchangedSlug} slug={form.slug} message={slugMessage} submitted={submitted} />
              {canEdit ? (
                <button type="button" onClick={() => reveal(`${id}-slug`)} className="rounded-sm font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11">
                  Edit
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <span className="inline-flex items-center gap-1">
            <Label htmlFor={`${id}-campaign`}>Campaign</Label>
            <InfoTip label="About campaigns">Sets the source and medium the visit reports as.</InfoTip>
          </span>
          <CampaignPicker
            id={`${id}-campaign`}
            value={form.campaignId}
            onChange={(value) => set("campaignId", value)}
            campaigns={liveCampaigns}
            onCreate={createCampaign}
            defaults={{ name: form.name.trim() || "New campaign", ...guessChannel(form.name, OTHER_CHANNEL) }}
            startCreating={liveCampaigns.length === 0}
            invalid={!!show("campaign")}
            describedBy={`${id}-campaign-error`}
          />
          <FieldError id={`${id}-campaign-error`}>{show("campaign")}</FieldError>
          {startsCampaign ? <FieldHint>New draft. Create & copy starts it too.</FieldHint> : null}
          {liveCampaigns.length === 0 && !canCreateCampaign ? (
            <FieldHint>
              No campaigns yet.{" "}
              <Link href={campaignsHref} className="font-semibold text-foreground underline-offset-2 hover:underline">
                Create one first
              </Link>
              .
            </FieldHint>
          ) : null}
        </div>
        <div className="grid content-start gap-2">
          <Label htmlFor={`${id}-dest`}>Opens</Label>
          <Select value={form.destKind} onValueChange={(value) => set("destKind", value as Form["destKind"])}>
            <SelectTrigger id={`${id}-dest`} className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DESTINATION_KINDS.map((kind) => {
                const Icon = DEST_ICONS[kind];
                return (
                  <SelectItem key={kind} value={kind}>
                    <span className="inline-flex items-center gap-2">
                      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      {DESTINATION_LABELS[kind].label}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </div>

      {form.destKind === "villa" ? villaField() : null}

      <div className="grid gap-3">
        <button
          type="button"
          aria-expanded={more}
          aria-controls={`${id}-more`}
          onClick={() => setMore((open) => !open)}
          className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-sm transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="font-medium text-foreground">More</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{moreSummary}</span>
          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", more && "rotate-180")} />
        </button>
        <ExpandableContent
          open={more}
          id={`${id}-more`}
          onOpened={() => {
            if (focusOnOpen.current) document.getElementById(focusOnOpen.current)?.focus();
            focusOnOpen.current = null;
          }}
        >
          <div className="grid gap-5 pt-1">
            {slugLocked && link ? (
              <div className="grid justify-items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
                <p className="text-muted-foreground">Live links keep their address. Need another? Duplicate it.</p>
                <Button disabled={!access.capabilities.draft} type="button" variant="outline" size="sm" onClick={() => onDuplicate(link)}>
                  Duplicate as a new link
                </Button>
              </div>
            ) : (
              <div className="grid gap-2">
                <Label htmlFor={`${id}-slug`}>Short link</Label>
                <InputGroup prefix={shortUrl(origin, "/").display} invalid={!!show("slug")}>
                  <input
                    id={`${id}-slug`}
                    value={form.slug}
                    onChange={(event) => editSlug(normalizeSlugInput(event.target.value))}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="f2"
                    aria-invalid={show("slug") || (slugMessage && form.slug) ? true : undefined}
                    aria-describedby={`${id}-slug-msg`}
                    className="px-3 font-mono text-sm text-foreground max-md:text-base"
                  />
                </InputGroup>
                <div id={`${id}-slug-msg`} className="min-h-4 text-xs">
                  {slugMessage && (form.slug || submitted) ? (
                    <>
                      <span className="font-medium text-destructive">{slugMessage}</span>
                      {slugState.status === "error" && <Button type="button" size="sm" variant="ghost" onClick={() => setSlugAttempt((attempt) => attempt + 1)}>Retry availability check</Button>}
                    </>
                  ) : (
                    <span className="text-muted-foreground">Short and easy to type, like f2 or spa-week. Fixed once live.</span>
                  )}
                </div>
              </div>
            )}

            <div className="grid content-start gap-2">
              <Label htmlFor={`${id}-placement`}>
                Placement <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id={`${id}-placement`}
                value={form.placement}
                onChange={(event) => set("placement", event.target.value)}
                placeholder="e.g. Pinned post, Lamai café poster"
                autoComplete="off"
              />
              <FieldHint>Where it’s shared. Only staff see this.</FieldHint>
            </div>

            {form.destKind === "booking" ? villaField() : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid content-start gap-2">
                <Label htmlFor={`${id}-locale`}>Language</Label>
                <Select value={form.locale} onValueChange={(value) => set("locale", value)}>
                  <SelectTrigger id={`${id}-locale`} className="h-10 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={AUTO_LOCALE}>Guest’s language</SelectItem>
                    {locales.map((locale) => (
                      <SelectItem key={locale} value={locale}>
                        {localeLabel(locale)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldHint>Pick one only for a post written in that language.</FieldHint>
              </div>
              <div className="grid content-start gap-2">
                <Label htmlFor={`${id}-coupon`}>
                  Coupon <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Select value={form.couponId} onValueChange={(value) => set("couponId", value)}>
                  <SelectTrigger id={`${id}-coupon`} className="h-10 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_COUPON}>No coupon</SelectItem>
                    {usableCoupons.map((item) => (
                      <SelectItem key={item._id} value={item._id}>
                        <span className="font-mono">{item.code}</span> · {benefitLabel(item.rules.benefit)}
                        {couponState(item, today) !== "active" ? ` · ${COUPON_STATE[couponState(item, today)].label.toLowerCase()}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldHint>Guests get the better of this or the direct offer.</FieldHint>
              </div>
            </div>

            <ChoiceGroup
              name={`${id}-entry`}
              label="Entry"
              value={form.entry}
              onChange={(value) => set("entry", value)}
              options={[
                { value: "link", label: "Digital link", hint: "For posts, bios and messages", icon: Link2 },
                { value: "qr", label: "QR offer card", hint: "Printed or posted as an image", icon: QrCode },
              ]}
            />

            <section aria-label="Preview" className="grid gap-3 rounded-lg border border-border bg-muted/40 p-4">
              <div className="flex items-center gap-2">
                <p className="admin-eyebrow">Preview</p>
                {link ? <StatusBadge {...LINK_STATUS[link.status]} className="ms-auto" /> : null}
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 flex-1 break-all font-mono text-base font-semibold text-foreground">{url.display}</span>
                {link && link.status !== "draft" ? (
                  <CopyButton text={url.full} label={`Copy ${url.display}`} />
                ) : link ? (
                  <span className="text-xs text-muted-foreground">Publish first</span>
                ) : null}
              </div>
              <FactList
                rows={[
                  ["Opens", destinationLabel(destinationOf(form), villaName) + (form.locale !== AUTO_LOCALE ? ` · ${localeLabel(form.locale)}` : "")],
                  [
                    "Offer",
                    coupon ? (
                      <span className="grid justify-items-start gap-1">
                        <CouponChip code={coupon.code} dim={couponLive !== "active"} />
                        <span className="text-xs text-muted-foreground">
                          {benefitLabel(coupon.rules.benefit)} · {couponRulesLine(coupon.rules)}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No coupon. Website stays keep the direct offer.</span>
                    ),
                  ],
                  [
                    "Entry",
                    form.entry === "qr" ? "QR card. The code opens this short link; nothing else is added." : "Digital link",
                  ],
                ]}
              />
            </section>
          </div>
        </ExpandableContent>
        {/* A coupon guests can't use is a problem to see, so it isn't folded away. */}
        {coupon && couponLive && couponLive !== "active" ? (
          <Callout tone="warning" title={`${coupon.code} is ${COUPON_STATE[couponLive].label.toLowerCase()}`}>
            The link still works, but guests won’t see this offer until the coupon is live again.
          </Callout>
        ) : null}
      </div>
      </fieldset>
      {link ? history?.(link._id) : null}
    </>
  );

  function villaField() {
    return (
      <div className="grid gap-2">
        <Label htmlFor={`${id}-villa`} className={form.destKind === "villa" ? undefined : "text-xs text-muted-foreground"}>
          {form.destKind === "villa" ? "Villa" : "Villa to preselect (optional)"}
        </Label>
        <Select value={form.villa || ANY_VILLA} onValueChange={(value) => set("villa", value === ANY_VILLA ? "" : value)}>
          <SelectTrigger id={`${id}-villa`} className="h-10 w-full" aria-invalid={show("villa") ? true : undefined} aria-describedby={`${id}-villa-error`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_VILLA}>{form.destKind === "villa" ? "Choose a villa" : "Any villa"}</SelectItem>
            {properties.map((property) => (
              <SelectItem key={property._id} value={property.slug}>
                {property.name}
                {property.status !== "active" ? ` · ${property.status === "draft" ? "Draft" : "Archived"} · not public` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError id={`${id}-villa-error`}>{show("villa")}</FieldError>
        {villaHidden && villa ? (
          <Callout tone="warning" title={`${villa.name} isn’t public`}>
            Guests would see “page not found”, so this link can’t be live until the villa is active.
            {link?.status === "active" ? " Saving this change on a live link will be refused." : " You can save it as a draft."}
          </Callout>
        ) : null}
      </div>
    );
  }

  if (!link && canEdit) {
    return (
      <CreateSheetForm
        onSubmit={(event, how) => void save(event, how)}
        onCancel={onCancel}
        saving={saving ? mode : null}
        error={saveError}
        liveLabel={canGoLive ? "Create & copy" : undefined}
        liveIcon={<Copy aria-hidden className="size-4" />}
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

/** "is free", "Checking…" or the problem, after the slug under the name. */
function SlugStatus({ state, ok, unchanged, slug, message, submitted }: { state: SlugState; ok: boolean; unchanged: boolean; slug: string; message: string | null; submitted: boolean }) {
  if (state.status === "checking") {
    return (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Spinner label="Checking" className="size-3.5" />
        Checking…
      </span>
    );
  }
  if (ok && slug && !unchanged) {
    return (
      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
        <CircleCheck aria-hidden className="size-3.5" />
        is free
      </span>
    );
  }
  if (message && (slug || submitted)) return <span className="font-medium text-destructive">{message}</span>;
  return null;
}
