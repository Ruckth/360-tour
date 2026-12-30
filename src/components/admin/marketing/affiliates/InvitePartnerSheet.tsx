import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation } from "convex/react";
import { PARTNER_LOCALES, PARTNER_TYPES, type PartnerLocale } from "convex/shared/partnerPayout";
import { Share2, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { PARTNER_LOCALE_LABELS, PARTNER_TYPE_LABELS, partnerSlug } from "./partner-fields";
import { CampaignPicker } from "../CampaignPicker";
import { Callout, CopyButton } from "../MarketingBits";
import type { CampaignOption, MarketingActions } from "../types";

/**
 * Invite a partner to sign in to the partner portal. Saves a new partner, active at once ("Active now",
 * on by default: its /r/ link opens and its sales earn, as Activate on the Overview would) or paused, then
 * makes a one-use join link that lasts 14 days. Nothing is sent: the owner copies the link or shares it
 * on LINE. "Add without invite" opens the full New partner form instead (link name, properties, dates,
 * notes). If the partner saved but the link didn't, the sheet says so and Retry makes the link only.
 */

const INVITE_TEXT: Record<PartnerLocale, (link: string) => string> = {
  th: (link) => `เชิญเป็นพาร์ทเนอร์ 360 Tour เปิดลิงก์นี้เพื่อเข้าสู่ระบบ (ใช้ได้ครั้งเดียว ภายใน 14 วัน) ${link}`,
  en: (link) => `You're invited to be a 360 Tour partner. Open this link to sign in (one use, within 14 days): ${link}`,
  zh: (link) => `诚邀您成为 360 Tour 合作伙伴。请打开此链接登录（仅限使用一次，14 天内有效）：${link}`,
};

/** The join link with Copy and Share on LINE. The link is the partner's key: share it only with them. */
export function InviteLink({ url, expiresAt, locale }: { url: string; expiresAt: number; locale: PartnerLocale }) {
  const link = typeof window === "undefined" ? url : new URL(url, window.location.origin).href;
  return (
    <div className="grid gap-2">
      <div className="flex min-w-0 items-center gap-1 rounded-lg border border-border bg-muted/40 py-1 pe-1 ps-3">
        <span className="min-w-0 flex-1 break-all font-mono text-xs" data-testid="partner-invite-link">{link}</span>
        <CopyButton text={link} label="Copy invite link" />
      </div>
      <p className="text-xs text-muted-foreground">One use. Expires {staffDateTime(expiresAt)}. Share it only with this partner.</p>
      <ButtonLink
        href={`https://line.me/R/share?text=${encodeURIComponent(INVITE_TEXT[locale](link))}`}
        target="_blank"
        rel="noopener noreferrer"
        size="sm"
        variant="outline"
        className="justify-self-start"
      >
        <Share2 className="size-4" aria-hidden="true" />
        Share on LINE
      </ButtonLink>
    </div>
  );
}

/** A phone number (digits, spaces, dashes, a leading +) goes to the phone; anything else is a LINE ID. */
function splitContact(value: string): { contactPhone?: string; lineId?: string } {
  const text = value.trim();
  if (!text) return {};
  return /^\+?[\d\s()-]{8,}$/.test(text) ? { contactPhone: text } : { lineId: text };
}

/** A link name from the partner's name, else its LINE ID, else a short random one (Thai names have no letters to keep). */
function inviteSlug(name: string, lineId: string | undefined, retry: boolean) {
  const base = partnerSlug(name) || partnerSlug(lineId?.replace(/^@/, "") ?? "") || "partner";
  if (!retry && base !== "partner") return base;
  return `${base.slice(0, 25)}-${Math.random().toString(36).slice(2, 6)}`;
}

type Invited = { url: string; expiresAt: number; locale: PartnerLocale; name: string; active: boolean };

type TypeOption = { value: string; label: string };
const FIXED_TYPES: TypeOption[] = PARTNER_TYPES.map((value) => ({ value, label: PARTNER_TYPE_LABELS[value] }));

export function InvitePartnerSheet({ open, onOpenChange, campaigns, partnerTypes, onCreateCampaign, onInvited, onAddWithoutInvite }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaigns: CampaignOption[] | undefined;
  /** The programme's partner types (Settings); today's fixed list when absent. */
  partnerTypes?: TypeOption[];
  /** Left out when the role can't create campaigns. */
  onCreateCampaign?: MarketingActions["saveCampaign"];
  onInvited: () => void;
  /** Opens the full New partner form (no sign-in link); left out when there is none to open. */
  onAddWithoutInvite?: () => void;
}) {
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed && open);
  /** Every way out of a half-typed invite: asks, then goes. */
  const leave = async (go: () => void) => {
    if (!(await confirmDiscard())) return;
    flushSync(() => setTyped(false));
    go();
  };
  const close = () => void leave(() => onOpenChange(false));
  return (
    <Sheet open={open} onOpenChange={(next) => { if (next) onOpenChange(true); else close(); }}>
      <SheetContent header={<SheetTitle>Invite a partner</SheetTitle>}>
        {open ? <InviteForm campaigns={campaigns} partnerTypes={partnerTypes?.length ? partnerTypes : FIXED_TYPES} onCreateCampaign={onCreateCampaign} onInvited={onInvited} onTyped={setTyped}
          onAddWithoutInvite={onAddWithoutInvite && (() => void leave(onAddWithoutInvite))} onClose={close} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function InviteForm({ campaigns, partnerTypes, onCreateCampaign, onInvited, onTyped, onAddWithoutInvite, onClose }: {
  campaigns: CampaignOption[] | undefined;
  partnerTypes: TypeOption[];
  onCreateCampaign?: MarketingActions["saveCampaign"];
  onInvited: () => void;
  onTyped: (typed: boolean) => void;
  onAddWithoutInvite?: () => void;
  onClose: () => void;
}) {
  const save = useMutation(api.marketing.commands.saveAffiliate.saveAffiliate);
  const invite = useMutation(api.marketing.commands.createPartnerInvite.createPartnerInvite);
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [type, setType] = useState(partnerTypes[0]!.value);
  const [locale, setLocale] = useState<PartnerLocale>("th");
  const [campaignId, setCampaignId] = useState(campaigns?.[0]?._id ?? "");
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [invited, setInvited] = useState<Invited | null>(null);
  // Saved before the link was made: a retry makes the link only, never a second partner.
  const [savedId, setSavedId] = useState<Id<"marketingAffiliates"> | null>(null);

  const typed = savedId === null && !invited && Boolean(name.trim() || contact.trim() || email.trim());
  useEffect(() => {
    onTyped(typed);
    return () => onTyped(false);
  }, [typed, onTyped]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return setError("Enter the partner's name.");
    if (!campaignId) return setError("Choose a campaign.");
    setSaving(true);
    setError("");
    const contactFields = splitContact(contact);
    const args = {
      name: name.trim(), campaignId: campaignId as Id<"marketingCampaigns">, partnerType: type, locale,
      contactEmail: email.trim() || undefined, ...contactFields, ...(active ? { active: true } : {}),
    };
    try {
      let affiliateId = savedId;
      if (!affiliateId) {
        try {
          affiliateId = await save({ ...args, slug: inviteSlug(name, contactFields.lineId, false) });
        } catch (err) {
          // Another partner already has this link name: keep the name and add a short suffix.
          if (!/taken/i.test(errorText(err, ""))) throw err;
          affiliateId = await save({ ...args, slug: inviteSlug(name, contactFields.lineId, true) });
        }
        setSavedId(affiliateId);
      }
      const link = await invite({ affiliateId });
      setInvited({ ...link, locale, name: name.trim(), active });
      onInvited();
    } catch (err) {
      setError(errorText(err, "Couldn’t invite this partner."));
    } finally {
      setSaving(false);
    }
  }

  if (invited) {
    return (
      <div className="mt-2 grid gap-4">
        <SheetDescription>
          Send this link to {invited.name}. They sign in with LINE, phone or email.
          {invited.active ? null : " The partner is paused until you activate it on Overview."}
        </SheetDescription>
        <InviteLink url={invited.url} expiresAt={invited.expiresAt} locale={invited.locale} />
        <Button type="button" size="sm" className="justify-self-start" onClick={onClose}>Done</Button>
      </div>
    );
  }

  return (
    <>
      <SheetDescription>
        Makes a sign-in link for the partner portal. Nothing is sent: copy it or share it on LINE.
      </SheetDescription>
      <form className="mt-4 grid gap-3" noValidate onSubmit={(event) => void submit(event)}>
        {/* Saved already: only the link is left to make, so the partner's details are fixed. */}
        <fieldset disabled={savedId !== null} className="m-0 grid min-w-0 gap-3 border-0 p-0">
          <div className="grid gap-1.5">
            <FieldLabel htmlFor="invite-name">Name</FieldLabel>
            <Input id="invite-name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor="invite-contact">Phone or LINE ID</FieldLabel>
            <Input id="invite-contact" value={contact} placeholder="081 234 5678 or @line.id" onChange={(event) => setContact(event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor="invite-email">Email (optional)</FieldLabel>
            <Input id="invite-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">Partner type</span>
            <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Partner type" value={type} onValueChange={setType}>
              {partnerTypes.map((option) => <ToggleGroupItem key={option.value} value={option.value}>{option.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">Language</span>
            <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Language" value={locale} onValueChange={setLocale}>
              {PARTNER_LOCALES.map((value) => <ToggleGroupItem key={value} value={value}>{PARTNER_LOCALE_LABELS[value]}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor="invite-campaign">Campaign</FieldLabel>
            <CampaignPicker
              id="invite-campaign"
              value={campaignId}
              onChange={setCampaignId}
              campaigns={campaigns ?? []}
              onCreate={onCreateCampaign}
              defaults={{ name: name.trim() ? `${name.trim()} referrals` : "Partner referrals", source: "partner", medium: "affiliate" }}
            />
          </div>
          <label className="flex items-center justify-between gap-3 border-t border-border pt-2">
            <span className="grid gap-0.5">
              <span id="invite-active-label" className="text-sm font-medium">Active now</span>
              <span id="invite-active-hint" className="text-xs text-muted-foreground">
                {active ? "Their link works and sales earn from today." : "Paused: activate it on Overview later."}
              </span>
            </span>
            <Switch
              id="invite-active"
              checked={active}
              disabled={savedId !== null}
              onCheckedChange={setActive}
              aria-labelledby="invite-active-label"
              aria-describedby="invite-active-hint"
            />
          </label>
        </fieldset>
        {savedId !== null && error ? (
          <Callout tone="danger" role="alert" title={`${name.trim()} is saved, but the invite link wasn’t made`}>
            {error} Retry makes the link only, not a second partner.
          </Callout>
        ) : error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" className="mt-1" disabled={saving || !campaigns}>
          <UserPlus className="size-4" aria-hidden="true" />
          {savedId !== null ? (saving ? "Making the link…" : "Retry invite link") : saving ? "Inviting…" : "Make invite link"}
        </Button>
        {onAddWithoutInvite && savedId === null ? (
          <p className="text-xs text-muted-foreground">
            Need a link name, properties, dates or notes?{" "}
            <Button type="button" variant="link" size="sm" className="text-xs" onClick={onAddWithoutInvite}>Add without invite</Button>
          </p>
        ) : null}
      </form>
    </>
  );
}
