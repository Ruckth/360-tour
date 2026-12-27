import { maskContact } from "convex/shared/phoneText";
import type { CustomerLens } from "convex/shared/customerLens";
import { useContext, type ReactNode, type Ref } from "react";
import type { CustomerDetail } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { CustomerTagRow } from "./CustomerTags";
import { TierBadge } from "./TierBadge";
import { contactLabel, initials, TOUCH } from "./customer-ui";
import { ProfileTabsOnly, type ProfileData } from "./use-profile-data";

const TEXT_LINK = cn("inline-flex items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH);

/**
 * The profile's top: initials, name with tier (and VIP for finance), masked contact with Show contact,
 * the customer's tags, and the actions the page or panel passes in (checkout, the ⋯ menu). The same
 * header serves the full page and the quick view.
 */
export function ProfileHeader({ profile, lens, data, compact, merged, archived, contact, headingRef, headingId, headingLevel = "h2", toast, actions, busy }: {
  profile: CustomerDetail;
  lens: CustomerLens | null;
  data: ProfileData;
  /** The quick view: smaller avatar, actions on their own row. */
  compact: boolean;
  merged: boolean;
  archived: boolean;
  contact: { id: string; revealed: boolean; toggle: () => void };
  headingRef?: Ref<HTMLHeadingElement>;
  headingId?: string;
  headingLevel?: "h1" | "h2";
  toast: ReturnType<typeof useToast>;
  actions: ReactNode;
  busy: boolean;
}) {
  const Heading = headingLevel;
  const hasContact = Boolean(profile.phone || profile.email);
  const revealed = Boolean(lens?.contact) && contact.revealed;
  const vip = Boolean(lens?.finance) && data.value?.finance?.vip;
  // The customer visit page already names them above its tabs: here the name is for a screen reader and focus.
  const named = useContext(ProfileTabsOnly) !== null && !compact;
  // There it is no second heading either, only the place focus returns to.
  const Name = named ? "p" : Heading;
  return (
    <header aria-busy={busy} className={cn("grid items-start gap-x-4 gap-y-3", named ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[auto_minmax(0,1fr)]", !named && !compact && !!actions && "max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-x-2 lg:grid-cols-[auto_minmax(0,1fr)_auto]")}>
      {named ? null : <span aria-hidden className={cn("grid place-items-center rounded-full bg-muted font-semibold", compact ? "size-12 text-base" : "size-14 text-lg sm:size-16 sm:text-xl")}>{initials(profile.name)}</span>}
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Name ref={headingRef} id={headingId} tabIndex={-1} className={named ? "sr-only" : "text-2xl font-semibold outline-none [overflow-wrap:anywhere]"}>{profile.name}</Name>
          {merged ? <Badge variant="muted">Merged</Badge> : archived ? <Badge variant="muted">Archived</Badge> : <TierBadge tier={data.value?.tier} />}
          {vip ? <Badge variant="gold" title="VIP: Gold tier and above">VIP</Badge> : null}
        </div>
        <div id={contact.id} aria-live="polite" className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          {revealed ? <>
            {profile.phone ? <a href={`tel:${profile.phone}`} className={cn(TEXT_LINK, "text-foreground [overflow-wrap:anywhere]")}>{profile.phone}</a> : null}
            {profile.email ? <a href={`mailto:${profile.email}`} className={cn(TEXT_LINK, "text-foreground [overflow-wrap:anywhere]")}>{profile.email}</a> : null}
          </> : <span>{contactLabel(profile.contact ?? maskContact(profile.phone, profile.email))}</span>}
          {hasContact && lens?.contact ? (
            <Button variant="link" className={cn("h-auto p-0", TOUCH)} aria-expanded={revealed} onClick={contact.toggle}>
              {revealed ? "Hide contact" : "Show contact"}
            </Button>
          ) : null}
        </div>
        {/* Tags (Customers redesign PR 2); a merged profile's tags moved to the kept customer. */}
        {merged ? null : (
          <InlineErrorBoundary resetKey={profile._id} message="Couldn't load tags." renderFallback={() => <p className="text-xs text-muted-foreground">Couldn&apos;t load tags.</p>}>
            <CustomerTagRow customerId={profile._id} editable={!archived} toast={toast} className="mt-1" />
          </InlineErrorBoundary>
        )}
      </div>
      {actions ? <div className={cn("flex flex-wrap items-center gap-2", compact ? "col-span-full" : "sm:max-lg:col-span-full lg:justify-end")}>{actions}</div> : null}
    </header>
  );
}
