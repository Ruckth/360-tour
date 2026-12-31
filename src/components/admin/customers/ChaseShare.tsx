import { Menu } from "@base-ui/react/menu";
import { ChevronDown, Copy, Star, TicketPercent } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { CouponChip } from "@/components/admin/marketing/MarketingBits";
import { MENU_POPUP } from "@/components/admin/share/ReplyInsertMenu";
import { couponShareHint, shareUrl } from "@/components/admin/share/share-text";
import { useReviewRequestLink, useShareables, useSiteOrigin } from "@/components/admin/share/use-shareables";
import { cn } from "@/lib/utils";
import type { ChaseItem } from "./customer-chase";

/** Outreach that asks for a review, and outreach that brings a guest back with an offer. */
const REVIEW = new Set(["review_request"]);
const OFFER = new Set(["return_offer", "birthday", "anniversary"]);

const ITEM = "flex min-h-11 w-full cursor-default items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-sm outline-none select-none data-highlighted:bg-muted data-disabled:pointer-events-none data-disabled:opacity-55";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A To chase outreach row's share action: "Copy review link" on a review request (the Google
 * write-review link from Settings › Website), "Copy offer link" on a return offer, birthday or
 * anniversary (a coupon a guest can use today that has a live short link; Marketing access). Staff
 * paste it into their own message, then log the outcome as before. Renders nothing for other items
 * or when there is nothing to copy.
 */
export function ChaseShareAction({ item, name, onCopied, offer, onOffer }: {
  item: Pick<ChaseItem, "kind" | "trigger">;
  name: string;
  /** The toast: what was copied, or that copying failed. */
  onCopied: (message: string) => void;
  /** The coupon copied last in this list, offered again on the next row, and where to remember it. */
  offer?: string;
  onOffer?: (couponId: string) => void;
}) {
  if (item.kind !== "outreach" || !item.trigger) return null;
  if (REVIEW.has(item.trigger)) return <CopyReviewLink name={name} onCopied={onCopied} />;
  if (OFFER.has(item.trigger)) return <CopyOfferLink name={name} onCopied={onCopied} offer={offer} onOffer={onOffer} />;
  return null;
}

function CopyReviewLink({ name, onCopied }: { name: string; onCopied: (message: string) => void }) {
  const link = useReviewRequestLink();
  if (!link) return null;
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={`Copy review link for ${name}`}
      data-testid="chase-copy-review"
      onClick={async () => onCopied(await copyText(link) ? "Review link copied. Paste it in your message." : "Couldn’t copy. Find the link in Settings › Website.")}
    >
      <Star aria-hidden className="size-4 text-gold-text" /> Copy review link
    </Button>
  );
}

function CopyOfferLink({ name, onCopied, offer, onOffer }: { name: string; onCopied: (message: string) => void; offer?: string; onOffer?: (couponId: string) => void }) {
  const [wanted, setWanted] = useState(false);
  // A remembered coupon is looked up again: the list the first pick read is still open, so this asks nothing new.
  const shareables = useShareables(wanted || Boolean(offer));
  const origin = useSiteOrigin();
  // In the customer quick view (a modal dialog) the menu mounts inside it, or it takes no taps.
  const { container, ref } = useDialogContainer<HTMLButtonElement>();
  if (shareables === null) return null;
  const linked = shareables?.coupons.flatMap((coupon) => (coupon.linkSlug ? [{ ...coupon, linkSlug: coupon.linkSlug }] : []));
  // Only one that still works: a guest can use it today and its link is live.
  const last = linked?.find((coupon) => coupon._id === offer);
  const copy = async (coupon: { _id: string; code: string; linkSlug: string }) => {
    const copied = await copyText(shareUrl(origin, coupon.linkSlug));
    if (copied) onOffer?.(coupon._id);
    onCopied(copied ? `${coupon.code} link copied. Paste it in your message.` : "Couldn’t copy. Open the coupon in Marketing to copy its link.");
  };
  const picker = (
    <Menu.Root onOpenChange={(open) => { if (open) setWanted(true); }}>
      <Menu.Trigger ref={ref} data-testid="chase-copy-offer" aria-label={last ? `Another offer for ${name}` : `Copy offer link for ${name}`}
        className={cn(buttonVariants({ variant: last ? "ghost" : "outline", size: last ? "icon" : "default" }), last ? "size-11" : "min-h-11")}>
        {last ? <ChevronDown aria-hidden className="size-4" /> : <><TicketPercent aria-hidden className="size-4 text-gold-text" /> Copy offer link</>}
      </Menu.Trigger>
      <Menu.Portal container={container ?? undefined}>
        <Menu.Positioner className="z-50 outline-none" align="end" sideOffset={6} collisionPadding={8}>
          <Menu.Popup aria-label="Pick an offer" className={cn(MENU_POPUP, "w-72")} data-testid="chase-offer-menu">
            <Menu.Group>
              <Menu.GroupLabel className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">Copies the coupon’s link</Menu.GroupLabel>
              {linked === undefined ? <Menu.Item disabled className={ITEM}>Loading coupons…</Menu.Item>
                : linked.length === 0 ? <Menu.Item disabled className={cn(ITEM, "text-muted-foreground")}>No coupon has a live link. Publish one in Marketing › Links.</Menu.Item>
                : linked.map((coupon) => (
                  <Menu.Item
                    key={coupon._id}
                    className={ITEM}
                    onClick={() => void copy(coupon)}
                  >
                    <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
                      <CouponChip code={coupon.code} />
                      <span className="truncate text-xs text-muted-foreground">{couponShareHint(coupon)}</span>
                    </span>
                    <Copy aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Menu.Item>
                ))}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
  return last ? (
    <span className="inline-flex items-center">
      <Button type="button" variant="outline" className="min-h-11" data-testid="chase-copy-last" aria-label={`Copy ${last.code} link for ${name}`} onClick={() => void copy(last)}>
        <TicketPercent aria-hidden className="size-4 text-gold-text" /> Copy {last.code} link
      </Button>
      {picker}
    </span>
  ) : picker;
}
