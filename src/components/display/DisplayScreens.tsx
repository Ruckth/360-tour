import { formatOrderNumber, formatReceiptNumber } from "convex/shared/orderMath";
import { PAID_SHOWN_MS, type DisplayCoupon, type DisplayLine, type DisplayOrderState } from 'convex/shared/displayTypes';
import { Check, ReceiptText, Smartphone, TicketPercent } from "lucide-react";
import { useFormatter, useTranslations } from "use-intl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import { maskVoucherCodes } from "convex/shared/voucherCode";
import { diffRows, rowKey, stillPrinted } from "./receipt-roll";
import { ReceiptQrCard } from "./ReceiptQrCard";

/**
 * What the customer display shows: pairing code, welcome, and one receipt per order that prints
 * as staff add items, then totals, a PAID stamp and a cut once paid. Large type, landscape or portrait.
 */

type OrderState = Extract<DisplayOrderState, { state: "order" }>;
/**
 * A paid order may also name the gift vouchers it issued, by their masks only (W1·L1's display view).
 * The display never shows a full code, a note or a tender: masks pass through maskVoucherCodes too.
 */
type PaidState = Extract<DisplayOrderState, { state: "paid" }> & { voucherCodeMasks?: string[] };

/** Makes the paid order's receipt link (a URL), or null when the server won't. */
export type ReceiptLink = () => Promise<string | null>;
/** Once the guest has opened their receipt link, the Paid screen stays this much longer. */
const OPENED_SHOWN_MS = 10_000;
/** A screen without touch turns the cut paper into the QR card on its own after this long. */
const AUTO_QR_MS = 1600;
/** An unpaid order nobody has touched (changed or reopened at checkout) for this long gives way to the welcome screen. */
const IDLE_ORDER_MS = 30 * 60_000;

function Frame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main
      className={cn(
        "relative min-h-dvh overflow-hidden bg-background text-foreground antialiased",
        "bg-[radial-gradient(ellipse_80%_60%_at_50%_0%,color-mix(in_oklch,var(--gold)_10%,transparent),transparent)]",
        className,
      )}
    >
      {children}
    </main>
  );
}

/** The glass card the checkout uses for its order panel, at display size. */
const GLASS_CARD = "rounded-3xl border border-border/80 bg-card/95 shadow-xl shadow-navy/10 backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-card/80 dark:shadow-black/30";

export function Message({ children }: { children: ReactNode }) {
  return (
    <Frame className="grid place-items-center px-[8vw] text-center">
      <p className="max-w-3xl text-2xl leading-relaxed text-muted-foreground">{children}</p>
    </Frame>
  );
}

export function PairingCode({ code, notice }: { code: string; notice: string | null }) {
  const t = useTranslations("Display");
  const groups = [code.slice(0, 3), code.slice(3)];
  return (
    <Frame className="flex flex-col items-center justify-center gap-[6vh] px-[6vw] py-[6vh] text-center">
      <div className="space-y-4">
        <h1 className="text-4xl font-semibold tracking-tight lg:text-5xl">{t("pairTitle")}</h1>
        <p className="mx-auto max-w-3xl text-xl leading-relaxed text-muted-foreground lg:text-2xl">{t("pairBody")}</p>
      </div>
      <p aria-label={t("pairCodeLabel", { code: code.split("").join(" ") })} className="flex items-center gap-[0.35em] text-[clamp(2rem,min(11vw,20vh),9rem)]">
        {groups.map((group, index) => (
          <span key={index} aria-hidden className="flex gap-[0.12em]">
            {group.split("").map((char, i) => (
              <span
                key={i}
                className="grid h-[1.35em] w-[1em] place-items-center rounded-[0.18em] border border-border bg-card font-mono font-semibold leading-none text-foreground shadow-sm"
              >
                {char}
              </span>
            ))}
          </span>
        ))}
      </p>
      <div className="space-y-3">
        {notice ? <p className="mx-auto max-w-2xl text-lg font-medium text-foreground">{notice}</p> : null}
        <p className="text-lg text-muted-foreground">{t("pairExpires")}</p>
      </div>
    </Frame>
  );
}

/** When the screen should give way to the welcome screen, timed from server timestamps. */
function shownUntil(state: DisplayOrderState) {
  if (state.state === "order") return state.activeAt + IDLE_ORDER_MS;
  if (state.state === "paid") return state.paidAt + PAID_SHOWN_MS;
  return null;
}

/** Whether `until` (ms since epoch, null: never) is still ahead, updating when it passes. */
function useBefore(until: number | null) {
  const [before, setBefore] = useState(() => until === null || Date.now() < until);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-reads the clock for a new deadline; render can't call Date.now()
    setBefore(until === null || Date.now() < until);
    if (until === null) return;
    const id = window.setTimeout(() => setBefore(false), Math.max(0, until - Date.now()));
    return () => window.clearTimeout(id);
  }, [until]);
  return before;
}

/** The clock, ticking every second. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** A media query's answer, kept current (false on the server). */
function useMedia(query: string) {
  const subscribe = useCallback((onChange: () => void) => {
    const media = window.matchMedia?.(query);
    media?.addEventListener("change", onChange);
    return () => media?.removeEventListener("change", onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false, () => false);
}

/** Done is remembered per paid order (paidAt names it: the display gets no ids), across a reload too. */
const DONE_KEY = "display-done";
function rememberedDone() {
  try {
    return Number(window.sessionStorage.getItem(DONE_KEY)) || null;
  } catch {
    return null;
  }
}
function remember(paidAt: number | null) {
  try {
    if (paidAt === null) window.sessionStorage.removeItem(DONE_KEY);
    else window.sessionStorage.setItem(DONE_KEY, String(paidAt));
  } catch {
    // Kept in memory only.
  }
}

/** `receiptLink`: without it the Paid screen offers no Receipt on phone. */
export function Screen({ state, receiptLink }: { state: DisplayOrderState; receiptLink?: ReceiptLink }) {
  const showing = useBefore(shownUntil(state));
  // Done hides that order's Paid screen until the next order.
  const [doneFor, setDoneFor] = useState(rememberedDone);
  const ordering = state.state === "order";
  if (ordering && doneFor !== null) setDoneFor(null);
  useEffect(() => {
    if (ordering) remember(null);
  }, [ordering]);
  // Up before this receipt opened, so the order's first row prints too. On first open (a reload) the paper shows at once.
  const [opened, setOpened] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- marks the first commit; later receipts are new orders, not a reload
  useEffect(() => setOpened(true), []);
  if (state.state === "idle" || !showing || (state.state === "paid" && state.paidAt === doneFor)) return <Idle businessName={state.businessName} />;
  const done = (paidAt: number) => {
    setDoneFor(paidAt);
    remember(paidAt);
  };
  // One receipt per order: it stays mounted from the first item to Paid, so the paper only adds what is new.
  return <Receipt key={state.orderNumber ?? "draft"} state={state} fresh={opened} onDone={done} receiptLink={receiptLink} />;
}

function Idle({ businessName }: { businessName: string }) {
  const t = useTranslations("Display");
  return (
    <Frame className="flex flex-col items-center justify-center gap-8 px-[8vw] text-center">
      <span aria-hidden className="h-px w-20 bg-gold" />
      {businessName ? (
        <h1 className="text-balance font-serif text-6xl font-semibold leading-[1.05] tracking-tight lg:text-8xl">{businessName}</h1>
      ) : null}
      <p className="text-2xl text-muted-foreground lg:text-3xl">{t("welcome")}</p>
    </Frame>
  );
}

const canAnimate = (element: Element, reduced: boolean): boolean => !reduced && typeof element.animate === "function";

/** A row that just printed or changed lights up once: its gold overlay fades out (opacity only). */
function flash(row: Element) {
  row.querySelector("[data-flash]")?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1200, easing: "ease-out" });
}

/** The gold behind a row, at rest invisible. */
const FLASH = <span data-flash aria-hidden className="pointer-events-none absolute inset-0 rounded-lg bg-gold/30 opacity-0" />;

/**
 * The paper's rows print one at a time: each new row slides the paper up out of the slot by its
 * own height (transform only), then the next one follows. Changed rows flash in place. `initial`
 * rows show at once (see Receipt), and so does everything with reduced motion. `settled`: every
 * row has printed and its feed (and the stamp) has finished.
 */
function useReceiptRoll(lines: readonly DisplayLine[], rows: number, initial: number, reduced: boolean) {
  const paper = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  // Positions on the paper: rows, then the paid footer. A printed row that goes takes its place with it.
  const [visible, setVisible] = useState(initial);
  const [seen, setSeen] = useState(lines);
  // Positions on the paper as last committed. `visible` can be one ahead: a row its frame asked for in this render.
  const printed = useRef(visible);
  let shown = visible;
  if (seen !== lines) {
    setSeen(lines);
    // Count from what is on the paper, so a row asked for but never fed is asked for again and feeds.
    // eslint-disable-next-line react-hooks/refs -- reads the last commit; only the feed effect writes it
    const on = printed.current;
    shown = stillPrinted(diffRows(seen, lines, on), seen.length, on);
  }
  if (reduced || shown > rows) shown = rows;
  if (shown !== visible) setVisible(shown);
  // Positions whose feed has finished.
  const [landed, setLanded] = useState(initial);

  // Read by the feed's callbacks, so a new row (a fast scanner) never cuts the running feed short.
  const total = useRef(rows);
  const feeding = useRef(false);
  const frame = useRef(0);
  /** Schedules the next row unless a feed runs, a frame waits or nothing waits. */
  const next = () => {
    if (feeding.current || frame.current || printed.current >= total.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0;
      if (printed.current < total.current) setVisible(printed.current + 1);
    });
  };

  useLayoutEffect(() => {
    const view = viewport.current;
    const element = paper.current;
    if (!view || !element) return;
    const from = printed.current;
    printed.current = shown;
    // This effect takes over: drop a frame still waiting and start from what is on the paper now.
    window.cancelAnimationFrame(frame.current);
    frame.current = 0;
    view.scrollTop = view.scrollHeight;
    const fresh = shown > from ? [...element.querySelectorAll<HTMLElement>("[data-row]")].filter((row) => Number(row.dataset.row) >= from) : [];
    const height = fresh.reduce((sum, row) => sum + row.offsetHeight, 0);
    if (!height || !canAnimate(element, reduced)) {
      // Nothing to animate: these rows have landed.
      setLanded(shown);
      return;
    }
    fresh.forEach(flash);
    const stamp = fresh.find((row) => "stamp" in row.dataset)?.querySelector("[data-stamp-mark]")?.animate(
      [{ transform: "scale(1.8)", opacity: 0 }, { transform: "scale(0.94)", opacity: 1, offset: 0.7 }, { transform: "none", opacity: 1 }],
      { duration: 380, delay: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "backwards" },
    );
    const feed = element.animate([{ transform: `translateY(${height}px)` }, { transform: "none" }], {
      duration: Math.min(450, Math.max(200, height * 3)),
      easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    });
    // The next row waits for the feed, and the cut for the stamp to land.
    const running = stamp ? [feed, stamp] : [feed];
    let left = running.length;
    feeding.current = true;
    for (const animation of running) {
      animation.onfinish = () => {
        if (--left) return;
        feeding.current = false;
        setLanded(shown);
        next();
      };
    }
    return () => {
      for (const animation of running) {
        animation.onfinish = null;
        animation.cancel();
      }
      feeding.current = false;
    };
  }, [shown, reduced]);
  // After every commit, and after the feed above: a row may wait, new or left by a removal in the same render.
  useLayoutEffect(() => {
    total.current = rows;
    next();
  });
  useEffect(() => () => window.cancelAnimationFrame(frame.current), []);

  // A row whose quantity or price changed keeps its place and flashes, and so does a row new above the printed ones.
  const before = useRef(lines);
  useLayoutEffect(() => {
    const { added, changed } = diffRows(before.current, lines);
    const kept = before.current.length;
    before.current = lines;
    const element = paper.current;
    if (!element || !canAnimate(element, reduced)) return;
    for (const index of [...changed, ...added.filter((i) => i < kept)]) {
      const row = element.querySelector(`[data-row="${index}"]`);
      if (row) flash(row);
    }
  }, [lines, reduced]);

  return { paper, viewport, shown, settled: reduced || Math.min(landed, shown) >= rows };
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const NO_LINES: DisplayLine[] = [];
/** Touch screens get buttons; a TV or monitor without touch shows a countdown instead. */
const TOUCH = "(any-pointer: coarse)";

/**
 * Receipt on phone, once the paid paper is cut: whether the QR card shows instead of the paper, its link,
 * and when the screen goes after the guest opens it. Touch screens switch with a button; other screens
 * turn to the card on their own. The link is made the first time the card shows and kept in memory only,
 * so a reload makes a new one (the old QR still works).
 */
function useReceiptOnPhone(paid: PaidState | null, cut: boolean, touch: boolean, reduced: boolean, receiptLink: ReceiptLink | undefined) {
  // Off unless the server's switch is on (paid.receiptOnPhone).
  const available = cut && receiptLink !== undefined && paid !== null && paid.receiptOnPhone && paid.receiptNumber !== null;
  const opened = available && paid.receiptOpened;
  // Touch: the guest's choice. The guest opening the link turns the card up, whichever side was showing.
  const [chosen, setChosen] = useState(false);
  const [sawOpened, setSawOpened] = useState(false);
  if (sawOpened !== opened) {
    setSawOpened(opened);
    if (opened) setChosen(true);
  }
  // No touch: the card's turn comes a moment after the cut, at once with reduced motion.
  const [turned, setTurned] = useState(false);
  useEffect(() => {
    if (!available || touch || reduced) return;
    const id = window.setTimeout(() => setTurned(true), AUTO_QR_MS);
    return () => window.clearTimeout(id);
  }, [available, touch, reduced]);
  const showQr = available && (touch ? chosen : turned || reduced || opened);

  const [link, setLink] = useState<{ url: string | null } | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    // Opened already (a reload): the card says so, and no new link is needed.
    if (!showQr || opened || asked.current || !receiptLink) return;
    asked.current = true;
    receiptLink().then((url) => setLink({ url }), () => setLink({ url: null }));
  }, [showQr, opened, receiptLink]);

  // Timed from when this screen saw the open.
  const [openedUntil, setOpenedUntil] = useState<number | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the clock when the open arrives; render can't call Date.now()
    if (opened) setOpenedUntil(Date.now() + OPENED_SHOWN_MS);
  }, [opened]);

  return { available, opened, showQr, toggle: () => setChosen((was) => !was), url: link?.url ?? null, failed: link !== null && link.url === null, openedUntil };
}

/** `fresh`: the screen was already up when this receipt opened, so what it holds prints rather than showing at once. */
function Receipt({ state, fresh, onDone, receiptLink }: { state: OrderState | PaidState; fresh: boolean; onDone: (paidAt: number) => void; receiptLink?: ReceiptLink }) {
  const t = useTranslations("Display");
  const reduced = useMedia(REDUCED_MOTION);
  const touch = useMedia(TOUCH);
  const money = (amount: number) => formatMoney(amount, state.currency);
  const paid = state.state === "paid" ? state : null;
  const order = state.state === "order" ? state : null;
  // The coupon has its own row; "Discounts" is what staff took off.
  const coupon = state.coupon && state.coupon.saving > 0 ? state.coupon : null;
  // A server from before the Paid screen carried its rows sends none.
  const lines = state.lines ?? NO_LINES;
  const footer = paid ? paidRows(paid, lines, coupon, t, money) : [];
  const rows = lines.length + footer.length;
  // Opened on a screen that was already up: a new order's last row (often its first) prints, and the
  // rest shows at once. That covers a recalled order, a new order whose first update already holds 2+ rows,
  // and a receipt that remounts after the checkout's lease lapsed (its last row prints again). A fresh Paid
  // receipt prints only its totals. A reload shows everything.
  const [initial] = useState(() => (fresh ? (paid ? lines.length : Math.max(0, lines.length - 1)) : rows));
  const { paper, viewport, shown, settled } = useReceiptRoll(lines, rows, initial, reduced);
  const cut = paid !== null && settled;
  const items = lines.reduce((sum, line) => sum + line.qty, 0);
  const phone = useReceiptOnPhone(paid, cut, touch, reduced, receiptLink);
  // Opened on the phone: back to Welcome a few seconds later, remembered like Done.
  const staying = useBefore(phone.openedUntil);
  useEffect(() => {
    if (!staying && paid) onDone(paid.paidAt);
  }, [staying, paid, onDone]);

  const [overflow, setOverflow] = useState({ above: false, below: false });
  useEffect(() => {
    const element = viewport.current;
    if (!element || !paper.current) return;
    const measure = () => {
      const above = element.scrollTop > 1;
      const below = element.scrollHeight - element.clientHeight - element.scrollTop > 1;
      setOverflow((was) => (was.above === above && was.below === below ? was : { above, below }));
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    observer?.observe(paper.current);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [paper, viewport]);

  const steps = <ProgressSteps done={cut ? 3 : paid ? 2 : 0} items={items} paidAt={paid?.paidAt ?? null} receiptNumber={paid?.receiptNumber ?? null} onPhone={phone.opened} />;
  return (
    <Frame className="flex h-dvh flex-col">
      <header className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-8 gap-y-2 px-[5vw] pb-[3vh] pt-[5vh]">
        <p className="font-serif text-3xl font-semibold tracking-tight lg:text-4xl">{state.businessName}</p>
        <p className="text-2xl text-muted-foreground lg:text-3xl">
          {order ? (order.customerFirstName ? t("welcomeName", { name: maskVoucherCodes(order.customerFirstName) }) : t("yourOrder")) : null}
          {state.orderNumber !== null ? <span className="ml-4 tabular-nums">{order ? "· " : null}{t("orderNumber", { number: formatOrderNumber(state.orderNumber) })}</span> : null}
        </p>
      </header>

      <div className="grid min-h-0 flex-1 gap-[3vw] px-[5vw] pb-[5vh] portrait:grid-rows-[minmax(0,1fr)_auto] landscape:grid-cols-[minmax(0,1fr)_minmax(22rem,36%)] landscape:grid-rows-[minmax(0,1fr)]">
        <section className="flex min-h-0 flex-col">
          <p className="min-h-6 shrink-0 pb-2 text-sm text-muted-foreground">
            {phone.showQr ? null : [overflow.above ? t("moreAbove") : null, overflow.below ? t("moreBelow") : null].filter(Boolean).join(" · ")}
          </p>
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* The paper sits on the printer slot and grows upward; a long order scrolls. Receipt on phone folds it away. */}
            <div
              ref={viewport}
              data-away={phone.showQr || undefined}
              inert={phone.showQr}
              aria-hidden={phone.showQr || undefined}
              className="receipt-roll flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
            >
              <div ref={paper} data-cut={cut || undefined} className="receipt-paper mx-auto mt-auto w-full max-w-[44rem] bg-white px-[clamp(1rem,2.5vw,2rem)] pb-6 pt-8 font-mono text-neutral-800">
                <ol>
                  {lines.slice(0, shown).map((line, index) => (
                    <ReceiptLine key={rowKey(line, index)} index={index} line={line} coupon={state.coupon} money={money} />
                  ))}
                </ol>
                {footer.slice(0, Math.max(0, shown - lines.length)).map(({ key, node, stamp }, index) => (
                  <div key={key} data-row={lines.length + index} data-stamp={stamp || undefined} className="relative">
                    {FLASH}
                    <div className="relative">{node}</div>
                  </div>
                ))}
              </div>
            </div>
            {phone.available ? (
              <div
                data-shown={phone.showQr || undefined}
                inert={!phone.showQr}
                aria-hidden={phone.showQr ? undefined : true}
                // pointer-events too, for WebViews without `inert`: the paper under it still scrolls.
                className={cn("receipt-qr absolute inset-0 grid place-items-center", !phone.showQr && "pointer-events-none")}
              >
                <ReceiptQrCard url={phone.url} opened={phone.opened} failed={phone.failed} />
              </div>
            ) : null}
          </div>
          <div aria-hidden className="relative z-10 mx-auto h-10 w-full max-w-[48rem] shrink-0 rounded-t-2xl border border-b-0 border-border bg-card shadow-[0_-8px_16px_-12px_rgb(0_0_0/0.3)]">
            <span className="absolute inset-x-[5%] -top-0.5 h-1.5 rounded-full bg-navy" />
          </div>
        </section>

        {paid ? (
          <aside className="flex flex-col justify-end gap-[4vh] landscape:self-end">
            <h1 className="text-balance text-5xl font-semibold leading-[1.05] tracking-tight lg:text-7xl">
              {paid.customerFirstName ? t("thankYouName", { name: maskVoucherCodes(paid.customerFirstName) }) : t("thankYou")}
            </h1>
            {steps}
            <div className="space-y-3">
              <p className="text-4xl font-semibold tabular-nums [overflow-wrap:anywhere] lg:text-5xl">
                {/* Deposits can cover the whole order; "฿0 paid" would read oddly. */}
                {paid.amountPaid > 0 ? t("amountPaid", { amount: money(paid.amountPaid) }) : t("paidInFull", { amount: money(paid.total) })}
              </p>
              <p className="text-xl text-muted-foreground tabular-nums lg:text-2xl">{t("vatIncludedIn", { vat: money(paid.vat), total: money(paid.total) })}</p>
              {coupon ? (
                <p className="inline-flex items-center gap-3 rounded-full border border-gold/50 bg-gold/10 px-6 py-2 text-xl font-medium text-gold-text tabular-nums [overflow-wrap:anywhere] lg:text-2xl" data-testid="display-coupon-saved">
                  <TicketPercent aria-hidden className="size-[1.1em] shrink-0" />
                  {t("savedWithCoupon", { amount: money(coupon.saving), code: coupon.code })}
                </p>
              ) : null}
              {paid.voucherCodeMasks?.length ? (
                <ul className="flex flex-wrap gap-3 text-xl text-muted-foreground lg:text-2xl" data-testid="display-voucher-codes">
                  {paid.voucherCodeMasks.map((mask, index) => (
                    <li key={index} className="rounded-full border border-border px-5 py-1.5 font-mono tracking-wide">{t("giftVoucherCode", { code: maskVoucherCodes(mask) })}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="min-h-16">
              {cut ? (
                <PaidActions
                  until={Math.min(paid.paidAt + PAID_SHOWN_MS, phone.openedUntil ?? Infinity)}
                  reduced={reduced}
                  touch={touch}
                  onDone={() => onDone(paid.paidAt)}
                  phone={phone.available ? { showQr: phone.showQr, toggle: phone.toggle } : null}
                />
              ) : null}
            </div>
          </aside>
        ) : order ? (
          <aside className="flex flex-col justify-end gap-[4vh] landscape:self-end">
            {steps}
            <OrderTotals order={order} coupon={coupon} money={money} reduced={reduced} />
          </aside>
        ) : null}
      </div>
    </Frame>
  );
}

type Money = (amount: number) => string;
type Translate = ReturnType<typeof useTranslations<"Display">>;

/** What the paper prints once paid: totals, VAT, the receipt number and the PAID stamp. No tenders. */
function paidRows(paid: PaidState, lines: readonly DisplayLine[], coupon: DisplayCoupon | null, t: Translate, money: Money) {
  const rows: { key: string; node: ReactNode; stamp?: boolean }[] = [
    { key: "rule", node: <div className="py-3"><div className="border-t-2 border-dashed border-neutral-300" /></div> },
  ];
  if (coupon) rows.push({ key: "coupon", node: <PaperRow label={t("couponRow", { code: coupon.code })} value={`−${money(coupon.saving)}`} /> });
  rows.push({ key: "total", node: <PaperRow label={t("total")} value={money(paid.total)} strong /> });
  rows.push({ key: "vat", node: <PaperRow label={t("vatIncluded")} value={money(paid.vat)} /> });
  // Worded as the Order screen had it.
  const advance = t(lines.some((line) => line.depositSurplus) ? "advanceApplied" : "paidInAdvance");
  if (paid.total > paid.amountPaid) rows.push({ key: "advance", node: <PaperRow label={advance} value={`−${money(paid.total - paid.amountPaid)}`} /> });
  if (paid.receiptNumber !== null) rows.push({ key: "receipt", node: <p className="px-3 pt-4 text-center text-xl tabular-nums">{t("receiptNumber", { number: formatReceiptNumber(paid.receiptNumber) })}</p> });
  rows.push({
    key: "stamp",
    stamp: true,
    node: (
      <div className="grid place-items-center pb-2 pt-5">
        <span data-stamp-mark className="relative -rotate-9 rounded-xl border-4 border-emerald-600 px-5 py-1.5 font-sans text-3xl font-bold uppercase tracking-[0.2em] text-emerald-600">{t("paidStamp")}</span>
      </div>
    ),
  });
  return rows;
}

function PaperRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-6 px-3 py-1.5 text-xl tabular-nums xl:text-2xl", strong && "text-2xl font-semibold xl:text-3xl")}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      <span className="shrink-0 text-right">{value}</span>
    </div>
  );
}

function ReceiptLine({ line, index, coupon, money }: { line: DisplayLine; index: number; coupon: DisplayCoupon | null; money: Money }) {
  const t = useTranslations("Display");
  const notes = [
    line.detail ? maskVoucherCodes(line.detail) : null,
    line.qty > 1 ? t("qtyTimes", { qty: line.qty, price: money(line.price) }) : null,
    line.price !== line.unitPrice ? t("priceWas", { price: money(line.unitPrice) }) : null,
    line.discount - line.couponDiscount > 0 ? t("lineDiscount", { amount: money(line.discount - line.couponDiscount) }) : null,
    line.couponDiscount > 0 && coupon ? t("lineCoupon", { amount: money(line.couponDiscount), code: coupon.code }) : null,
    line.deposit > 0 ? t(line.depositSurplus ? "lineDepositApplied" : "lineDeposit", { amount: money(line.deposit) }) : null,
    line.depositSurplus ? t("lineDepositSurplus", { amount: money(line.depositSurplus) }) : null,
  ].filter(Boolean);
  return (
    <li data-row={index} className="relative flex items-baseline gap-6 rounded-lg px-3 py-3">
      {FLASH}
      <div className="relative min-w-0 flex-1">
        <p className="break-words text-2xl font-medium leading-snug xl:text-3xl">{maskVoucherCodes(line.name)}</p>
        {notes.length ? (
          <p className="mt-1.5 flex flex-wrap gap-x-5 text-lg tabular-nums text-neutral-600 xl:text-xl">
            {notes.map((note, i) => <span key={i} className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</span>)}
          </p>
        ) : null}
      </div>
      <p className="relative max-w-[50%] shrink-0 text-right text-2xl font-semibold tabular-nums [overflow-wrap:anywhere] xl:text-3xl">{money(line.total)}</p>
    </li>
  );
}

/**
 * Order → Paid → Receipt. `done` counts the finished steps: 0 while ordering, 2 once paid, 3 when the receipt is cut.
 * `onPhone`: the guest opened their receipt link.
 */
function ProgressSteps({ done, items, paidAt, receiptNumber, onPhone }: { done: number; items: number; paidAt: number | null; receiptNumber: number | null; onPhone: boolean }) {
  const t = useTranslations("Display");
  const format = useFormatter();
  const steps = [
    { label: t("stepOrder"), note: t("stepItems", { count: items }) },
    { label: t("stepPaid"), note: paidAt === null ? null : format.dateTime(paidAt, { hour: "2-digit", minute: "2-digit" }) },
    { label: t("stepReceipt"), note: onPhone ? t("stepOnPhone") : receiptNumber === null || done < 3 ? null : formatReceiptNumber(receiptNumber) },
  ];
  return (
    <div className="relative">
      <span aria-hidden className="absolute inset-x-[16.66%] top-[1.125rem] h-1 -translate-y-1/2 rounded-full bg-border" />
      <span
        aria-hidden
        className="absolute left-[16.66%] top-[1.125rem] h-1 w-[66.68%] origin-left -translate-y-1/2 rounded-full bg-gold transition-transform duration-700 motion-reduce:transition-none"
        style={{ transform: `scaleX(${Math.max(0, done - 1) / 2})` }}
      />
      <ol aria-label={t("progress")} className="relative grid grid-cols-3 text-center">
        {steps.map((step, index) => {
          const finished = index < done;
          return (
            <li key={index} aria-current={index === done ? "step" : undefined} className="relative flex flex-col items-center gap-1.5 text-lg font-semibold">
              <span
                aria-hidden
                className={cn(
                  "grid size-9 place-items-center rounded-full border-2 bg-card text-base tabular-nums transition-colors duration-300 motion-reduce:transition-none",
                  finished ? "border-emerald-600 bg-emerald-600 text-white" : index === done ? "border-gold text-foreground ring-4 ring-gold/25" : "border-border text-muted-foreground",
                )}
              >
                {finished ? <Check className="size-5" strokeWidth={3} /> : index + 1}
              </span>
              {step.label}
              <span className="min-h-[1.5em] text-base font-medium tabular-nums text-muted-foreground">{step.note}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** How full Done's bar is with `left` ms to go: never past full, even when this screen's clock runs behind the server's. */
const barShare = (left: number) => Math.min(1, Math.max(0, left / PAID_SHOWN_MS));

/**
 * Touch screens get Done, which drains over the time the Paid screen stays up (`until`), and Receipt on
 * phone beside it when `phone` is given; other screens just say when it goes.
 */
function PaidActions({ until, reduced, touch, onDone, phone }: {
  until: number;
  reduced: boolean;
  touch: boolean;
  onDone: () => void;
  phone: { showQr: boolean; toggle: () => void } | null;
}) {
  const t = useTranslations("Display");
  const left = Math.max(0, until - useNow());
  const seconds = Math.ceil(left / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  // One linear drain over the time left; with reduced motion the bar just steps with the clock.
  const bar = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element || !canAnimate(element, reduced)) return;
    const remaining = Math.max(0, until - Date.now());
    const drain = element.animate([{ transform: `scaleX(${barShare(remaining)})` }, { transform: "scaleX(0)" }], { duration: remaining, easing: "linear", fill: "forwards" });
    return () => drain.cancel();
  }, [until, reduced, touch]);
  if (!touch) return <p className="display-line-in text-xl text-muted-foreground tabular-nums lg:text-2xl">{t("backToWelcomeIn", { time })}</p>;
  return (
    <div className="display-line-in flex gap-4">
      {phone ? (
        <button
          type="button"
          onClick={phone.toggle}
          className="flex min-h-16 items-center justify-center gap-3 rounded-2xl border-2 border-border bg-card px-6 text-2xl font-semibold text-foreground outline-none focus-visible:ring-4 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {phone.showQr ? <ReceiptText aria-hidden className="size-7" /> : <Smartphone aria-hidden className="size-7" />}
          {t(phone.showQr ? "showReceipt" : "receiptOnPhone")}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onDone}
        className="relative flex min-h-16 flex-1 items-center justify-center gap-3 overflow-hidden rounded-2xl border-2 border-primary bg-primary px-6 text-2xl font-semibold text-primary-foreground outline-none focus-visible:ring-4 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <Check aria-hidden className="size-7" />
        {t("done")}
        <span aria-hidden className="text-lg font-medium tabular-nums opacity-70">{time}</span>
        <span
          ref={bar}
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-1 origin-left bg-gold"
          style={reduced ? { transform: `scaleX(${barShare(left)})` } : undefined}
        />
      </button>
    </div>
  );
}

function OrderTotals({ order, coupon, money, reduced }: { order: OrderState; coupon: DisplayCoupon | null; money: Money; reduced: boolean }) {
  const t = useTranslations("Display");
  const staffDiscount = order.discount - (coupon?.saving ?? 0);
  const hasDepositSurplus = order.lines.some((line) => line.depositSurplus);
  return (
    <div className={cn(GLASS_CARD, "@container p-[clamp(1.5rem,3vw,2.75rem)]")}>
      <dl className="space-y-3 text-xl xl:text-2xl">
        <TotalRow label={t("subtotal")} value={money(order.subtotal)} />
        {staffDiscount > 0 ? <TotalRow label={t("discounts")} value={`−${money(staffDiscount)}`} /> : null}
        {coupon ? <TotalRow label={t("couponRow", { code: coupon.code })} value={`−${money(coupon.saving)}`} highlight /> : null}
        <TotalRow label={t("vatIncluded")} value={money(order.vat)} />
        {order.deposit > 0 ? <TotalRow label={t(hasDepositSurplus ? "advanceApplied" : "paidInAdvance")} value={`−${money(order.deposit)}`} /> : null}
      </dl>
      <div className="my-6 h-px bg-border" />
      <div className="flex flex-col gap-2">
        <p className="text-lg font-semibold uppercase tracking-[0.16em] text-muted-foreground">{t("toPay")}</p>
        {/* As in the checkout's Due: never wider than the card, wrapping if it must (e.g. ฿1,000,000.50 on a 1024px iPad). */}
        <p className="min-w-0 text-right text-[min(6.5rem,13cqi)] font-semibold leading-none tracking-tight tabular-nums [overflow-wrap:anywhere]">
          <span aria-hidden><CountUp value={order.due} format={money} reduced={reduced} /></span>
          <span className="sr-only" aria-live="polite">{money(order.due)}</span>
        </p>
      </div>
    </div>
  );
}

const COUNT_MS = 500;

/** A total that counts to its new value (ease-out), once per change. With reduced motion it just changes. */
function CountUp({ value, format, reduced }: { value: number; format: Money; reduced: boolean }) {
  const [shown, setShown] = useState(value);
  // With reduced motion the total just changes, and stays right when motion comes back.
  if (reduced && shown !== value) setShown(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (reduced || start === value) {
      from.current = value;
      return;
    }
    const began = performance.now();
    let frame = window.requestAnimationFrame(function step(now) {
      const k = Math.min(1, Math.max(0, now - began) / COUNT_MS);
      from.current = Math.round(start + (value - start) * (1 - (1 - k) ** 3));
      setShown(from.current);
      if (k < 1) frame = window.requestAnimationFrame(step);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [value, reduced]);
  return format(shown);
}

function TotalRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-6", highlight ? "font-medium text-gold-text" : "text-muted-foreground")}>
      <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}
