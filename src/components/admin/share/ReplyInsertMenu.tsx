import { Menu } from "@base-ui/react/menu";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { ChevronRight, Link2, MessageCircleQuestion, Plus, Star, TicketPercent } from "lucide-react";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { buttonVariants } from "@/components/ui/button";
import { EASE_OUT } from "@/components/ui/expandable";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { ChannelIcon } from "@/components/admin/admin-chat-format";
import type { AdminSession } from "@/components/admin/admin-chat-types";
import { sourceLabel } from "@/components/admin/labels";
import { CouponChip } from "@/components/admin/marketing/MarketingBits";
import { cn } from "@/lib/utils";
import { ReplyAnswerDialog } from "./ReplyAnswerDialog";
import { couponShareHint, couponShareText, insertAtCursor, linksForChannel, shareUrl, type ShareLink } from "./share-text";
import { useReviewRequestLink, useShareables, useSiteOrigin } from "./use-shareables";

/** Menus scale in from their trigger and fade; reduced motion shows them at once. */
export const MENU_POPUP =
  "max-h-(--available-height) max-w-[calc(100vw-1rem)] origin-(--transform-origin) overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none transition-[opacity,scale] duration-200 ease-out data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 motion-reduce:transition-none";
const ITEM =
  "flex min-h-11 w-full cursor-default items-center gap-2.5 rounded-md px-3 text-left text-sm font-medium outline-none select-none data-highlighted:bg-muted data-popup-open:bg-muted data-disabled:pointer-events-none data-disabled:opacity-55";
const GROUP_LABEL = "flex items-center gap-1.5 px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground";

export type InsertNote = { id: number; text: string; tone?: "error" };

/**
 * Puts text into the reply box at the caret (or over the selection), never sending it, then puts the
 * caret after it. `flash` changes on each insert, for `InsertFlash` to mark the box once. The caller
 * keeps the draft; this only computes and focuses.
 */
export function useReplyInsert({ inputRef, draft, onDraftChange, max }: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (value: string) => void;
  max: number;
}) {
  const [note, setNote] = useState<InsertNote | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote((current) => (current?.id === note.id ? null : current)), note.tone ? 6000 : 3500);
    return () => window.clearTimeout(timer);
  }, [note]);
  function insert(text: string, label: string) {
    const input = inputRef.current;
    const start = input?.selectionStart ?? draft.length;
    const end = input?.selectionEnd ?? draft.length;
    const result = insertAtCursor(draft, text, start, end, max);
    seq.current += 1;
    if (!result) {
      setNote({ id: seq.current, text: `${label} doesn’t fit. Shorten the reply first.`, tone: "error" });
      return;
    }
    onDraftChange(result.text);
    setNote({ id: seq.current, text: `Added ${label}` });
    setFlash(seq.current);
    // After the menu hands focus back: the caret goes after what was added.
    requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(result.caret, result.caret);
    });
  }
  return { note, insert, flash };
}

/** Insert flash: how long the reply box's gold edge takes to fade (seconds). */
const FLASH_SECONDS = 0.8;

/**
 * A gold edge over the reply box that fades out once after each insert (`flash` changes). Put it in a
 * `relative` wrapper around the box, with the box's rounding. Nothing with reduced motion: the
 * "Added …" note says the same.
 */
export function InsertFlash({ flash, className }: { flash: number | null; className?: string }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  if (flash === null || reduce || !ready) return null;
  return (
    <MotionFeatures>
      <m.span
        key={flash}
        aria-hidden
        data-testid="reply-insert-flash"
        className={cn("pointer-events-none absolute inset-0 ring-2 ring-gold/70", className)}
        initial={{ opacity: 1 }}
        animate={{ opacity: 0 }}
        transition={{ duration: FLASH_SECONDS, ease: EASE_OUT }}
      />
    </MotionFeatures>
  );
}

/** "Added SONGKRAN15 …" under the reply box: slides in, then fades. Read out once. */
export function InsertedNote({ note }: { note: InsertNote | null }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  return (
    <MotionFeatures>
      <p role="status" className="min-h-0 text-xs" data-testid="reply-insert-note">
        <AnimatePresence initial={false}>
          {note ? (
            <m.span
              key={note.id}
              className={cn(
                "mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 font-medium [overflow-wrap:anywhere]",
                note.tone ? "bg-destructive/10 text-destructive" : "bg-gold/10 text-gold-text",
              )}
              initial={ready && !reduce ? { opacity: 0, y: 6 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, transition: { duration: 0.15 } }}
              transition={reduce ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
            >
              {note.text}
            </m.span>
          ) : null}
        </AnimatePresence>
      </p>
    </MotionFeatures>
  );
}

function Submenu({ icon, label, container, children }: { icon: ReactNode; label: string; container: HTMLElement | null; children: ReactNode }) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger className={ITEM}>
        {icon}
        <span className="min-w-0 flex-1">{label}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Menu.SubmenuTrigger>
      <Menu.Portal container={container ?? undefined}>
        <Menu.Positioner className="z-50 outline-none" side="right" align="start" sideOffset={4} collisionPadding={8}>
          <Menu.Popup aria-label={label} className={cn(MENU_POPUP, "w-72")}>{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <Menu.Item disabled className={cn(ITEM, "font-normal text-muted-foreground")}>{children}</Menu.Item>;
}

function LinkItem({ link, onPick }: { link: ShareLink; onPick: (link: ShareLink) => void }) {
  return (
    <Menu.Item className={cn(ITEM, "py-1.5")} onClick={() => onPick(link)}>
      <span className="grid min-w-0 flex-1">
        <span className="truncate font-mono text-xs font-semibold">/{link.slug}</span>
        <span className="truncate text-xs font-normal text-muted-foreground">{link.name}{link.campaignName && link.campaignName !== link.name ? ` · ${link.campaignName}` : ""}</span>
      </span>
    </Menu.Item>
  );
}

/**
 * The reply box's ＋ Insert menu: an approved fact to edit (363), a coupon a guest can use today (its short link and code, or the code
 * alone), a published tracked link (this chat's app first) or the Google review link. Coupons and
 * links need Marketing access; the review link shows once it is saved in Settings › Website. Nothing
 * is sent until staff press Send.
 */
export function ReplyInsertMenu({ sessionId, channel, disabled, finalFocus, onInsert }: {
  sessionId: Id<"conversations">;
  channel: AdminSession["channel"];
  disabled?: boolean;
  /** Where focus goes when the menu closes: the reply box. */
  finalFocus: RefObject<HTMLTextAreaElement | null>;
  onInsert: (text: string, label: string) => void;
}) {
  const [wanted, setWanted] = useState(false);
  const [answering, setAnswering] = useState(false);
  // The picker takes focus when the menu closes for it, not the reply box.
  const toPicker = useRef(false);
  const shareables = useShareables(wanted);
  const reviewLink = useReviewRequestLink();
  const origin = useSiteOrigin();
  // On a phone the chat is a modal dialog: the menus mount inside it, or they show but take no taps.
  const { container, ref } = useDialogContainer<HTMLButtonElement>();
  const canMarketing = shareables !== null;
  const links = shareables ? linksForChannel(shareables.links, channel) : null;
  const app = sourceLabel(channel);
  return (
    <>
    <Menu.Root onOpenChange={(open) => { if (open) { setWanted(true); toPicker.current = false; } }}>
      <Menu.Trigger
        ref={ref}
        data-testid="reply-insert"
        aria-label="Insert an answer, coupon or link"
        disabled={disabled}
        className={cn(buttonVariants({ variant: "outline" }), "min-h-11 shrink-0 gap-1.5 px-3 max-md:w-11 max-md:rounded-xl max-md:px-0")}
      >
        <Plus aria-hidden className="size-4" />
        <span className="max-md:sr-only">Insert</span>
      </Menu.Trigger>
      <Menu.Portal container={container ?? undefined}>
        <Menu.Positioner className="z-50 outline-none" side="top" align="start" sideOffset={6} collisionPadding={8}>
          <Menu.Popup aria-label="Insert" finalFocus={() => !toPicker.current && finalFocus.current} className={cn(MENU_POPUP, "w-64")} data-testid="reply-insert-menu">
            <Menu.Item className={ITEM} onClick={() => { toPicker.current = true; setAnswering(true); }}>
              <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              Answer…
            </Menu.Item>
            {canMarketing ? (
              <>
                <Submenu icon={<TicketPercent aria-hidden className="size-4 shrink-0 text-gold-text" />} label="Coupon…" container={container}>
                  {shareables === undefined ? <Empty>Loading coupons…</Empty>
                    : shareables.coupons.length === 0 ? <Empty>No coupon a guest can use today.</Empty>
                    : shareables.coupons.map((coupon) => (
                      <Menu.Item key={coupon._id} className={cn(ITEM, "py-1.5")} onClick={() => onInsert(couponShareText(coupon, origin), coupon.code)}>
                        <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
                          <CouponChip code={coupon.code} />
                          <span className="truncate text-xs font-normal text-muted-foreground">{couponShareHint(coupon)}</span>
                        </span>
                      </Menu.Item>
                    ))}
                </Submenu>
                <Submenu icon={<Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />} label="Tracked link…" container={container}>
                  {links === null ? <Empty>Loading links…</Empty>
                    : links.mine.length + links.others.length === 0 ? <Empty>No published links yet.</Empty>
                    : <>
                      {links.mine.length ? (
                        <Menu.Group>
                          <Menu.GroupLabel className={GROUP_LABEL}><ChannelIcon channel={channel} className="size-3.5" /> For {app}</Menu.GroupLabel>
                          {links.mine.map((link) => <LinkItem key={link._id} link={link} onPick={(picked) => onInsert(shareUrl(origin, picked.slug), `/${picked.slug}`)} />)}
                        </Menu.Group>
                      ) : null}
                      {links.others.length ? (
                        <Menu.Group>
                          {links.mine.length ? <Menu.GroupLabel className={GROUP_LABEL}>Other links</Menu.GroupLabel> : null}
                          {links.others.map((link) => <LinkItem key={link._id} link={link} onPick={(picked) => onInsert(shareUrl(origin, picked.slug), `/${picked.slug}`)} />)}
                        </Menu.Group>
                      ) : null}
                    </>}
                </Submenu>
              </>
            ) : null}
            {reviewLink ? (
              <Menu.Item className={ITEM} onClick={() => onInsert(reviewLink, "the Google review link")}>
                <Star aria-hidden className="size-4 shrink-0 text-gold-text" />
                Google review link
              </Menu.Item>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
    {answering ? <ReplyAnswerDialog sessionId={sessionId} finalFocus={finalFocus} onPick={onInsert} onClose={() => setAnswering(false)} /> : null}
    </>
  );
}
