import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { CustomerLedger } from "@/components/admin/customers/CustomerLedger";
import { otherCurrency, TRANSACTION_FILTERS, type TransactionFilter } from "@/components/admin/customers/customer-transactions";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { SelectField } from "@/components/ui/select-field";
import { Toast, useToast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import { closeAddressPanel } from "@/platform/address-panel";
import { usePagePathname, usePageSearchParams, useRouter } from "@/platform/navigation";
import { withSearch, type AppHref } from "@/platform/href";
import { useResortBusinessDate } from "@/shared/format/dates";
import { wantsPackages } from "../page/visit-links";
import PaperView from "../papers/PaperView";
import type { CustomerTabProps } from "../types";
import { entryMatches, entryPapers, inFilter, joinRows, sortEntries, type Entry } from "./join";
import { docParam, paperRefOf, papersByRow, primaryPaper, SORTS, type Paper, type Sort } from "./model";
import { EntryActions, EntryItems, type DetailsProps } from "./pieces/EntryDetails";
import EntrySheet from "./pieces/EntrySheet";
import MoneyRows from "./pieces/MoneyRows";
import Refund from "./pieces/Refund";
import { clearReturn } from "./pieces/return-link";
import Companies from "./pieces/Companies";
import ToPay from "./pieces/ToPay";
import { MAX_PAGES, useFeed, usePapers } from "./pieces/use-pages";
import { useTakePayment, type Target } from "./pieces/use-take-payment";
import { PART } from "../look";

/** The Money tab: what is to pay, every transaction with its papers, and what the customer has on account. */
const MoneyTab: ComponentType<CustomerTabProps> = ({ customerId, permissions, openDoc }) =>
  permissions.includes("money")
    // A refusal, or access taken away while this is open, stays in this tab.
    ? <InlineErrorBoundary key={customerId} resetKey={customerId} message="Couldn't load the money here."
      renderFallback={(retry, error) => <Failed error={error} everyone={permissions.includes("openAll")} onRetry={retry} />}>
      <Money customerId={customerId} mayRefund={permissions.includes("refund")} openDoc={openDoc} />
    </InlineErrorBoundary>
    : <p role="status" className="mx-auto w-full max-w-6xl px-4 pb-6 text-sm text-muted-foreground sm:px-6">You can&apos;t see money here.</p>;
export default MoneyTab;

/** Why the tab couldn't be read, in the words that fit: not this person, not today, or the connection. */
function Failed({ error, everyone, onRetry }: { error: unknown; everyone: boolean; onRetry: () => void }) {
  const refused = errorText(error, "");
  const why = /isn't open to you/.test(refused) ? everyone ? "This customer can't be opened right now." : "This customer isn't open to you. You can open customers who have a visit today."
    : /^Not authorized|don’t have access|doesn't include/.test(refused) ? "Your access doesn't include money here."
    : "Couldn't load the money here. Check the connection and try again.";
  return (
    <div role="alert" className="mx-auto grid w-full max-w-6xl justify-items-start gap-3 px-4 pb-6 text-sm sm:px-6">
      <p className="text-destructive">{why}</p>
      <Button type="button" variant="ghost" className="min-h-11" onClick={onRetry}>Try again</Button>
    </div>
  );
}

function Money({ customerId, mayRefund, openDoc }: { customerId: Id<"customers">; mayRefund: boolean; openDoc?: string }) {
  const access = useStaffAccess();
  const today = useResortBusinessDate();
  const [filter, setFilter] = useState<TransactionFilter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("date");
  const [shownPages, setShownPages] = useState(1);
  const [refunding, setRefunding] = useState<Target | null>(null);
  const toast = useToast();
  const router = useRouter(), pathname = usePagePathname(), params = usePageSearchParams();
  const { take, receipt, busy } = useTakePayment(customerId, toast.fail);
  // The whole history is read and filtered here: a row may hold a receipt, a visit and a session at once.
  const feed = useFeed(customerId, today);
  const papers = usePapers(customerId);
  const unpaid = useQuery(api.pos.customerMoney.unpaid, { customerId, today });

  // Searching, filtering or sorting reads on by itself up to the cap; "Show older" always adds one.
  const wantsAll = search.trim() !== "" || sort !== "date" || filter !== "all";
  if (!feed.loading && feed.hasMore && (wantsAll && !feed.full || feed.pages.length < shownPages)) feed.more();
  // Papers are read back as far as the oldest row on screen.
  const oldestRow = Math.min(...feed.rows.map((row) => row.at)), oldestPaper = Math.min(...papers.papers.map((paper) => paper.at));
  if (!papers.loading && papers.hasMore && papers.pages.length < Math.max(MAX_PAGES, feed.pages.length * 2) && oldestPaper >= oldestRow) papers.more();

  const byRow = papersByRow(feed.rows, papers.papers);
  const entries = joinRows(feed.rows, feed.about);
  const found = entries.filter((entry) => inFilter(entry, filter) && (!search.trim() || entryMatches(entry, feed.about, byRow, search.trim())));
  const rows = sortEntries(found, sort, feed.about);
  // Nothing is called missing while pages are still on their way.
  // A row opens its paper, so the rows wait for the first of the papers too.
  const reading = !feed.pages.length || !papers.pages.length && papers.loading || !rows.length && (feed.loading || wantsAll && feed.hasMore && !feed.full);
  // Bills Unpaid doesn't list are opened from here, so that theirs alone get them as payer.
  const payerless = new Map((unpaid?.otherBills ?? []).map((bill) => [bill._id, { orderId: bill._id } as Target]));
  const inToPay = new Set<string>((unpaid?.items ?? []).map((item) => item.key));

  const shown = paperRefOf(openDoc);
  // The button a refund was opened from: these forms have no trigger of their own to go back to.
  const refundOpener = useRef<HTMLElement | null>(null);
  const refund = (target: Target) => { refundOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setRefunding(target); };
  const refunded = () => {
    setRefunding(null);
    const element = refundOpener.current;
    window.setTimeout(() => element?.focus(), 0);
  };
  // ?doc=: the paper beside the list. Opening adds a step to history, so Back closes it.
  const href = (doc: string | null): AppHref => {
    const next = new URLSearchParams(params.toString());
    if (doc) next.set("doc", doc);
    else next.delete("doc");
    return withSearch(pathname as AppHref, next.toString());
  };
  // The button a paper was opened from, which gets the focus back.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = opener.current;
    if (openDoc || !element) return;
    opener.current = null;
    const timer = window.setTimeout(() => element.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [openDoc]);
  const open = (paper: Pick<Paper, "ref">) => { if (document.activeElement instanceof HTMLElement && !shown) opener.current = document.activeElement; router.push(href(docParam(paper.ref)), { scroll: false }); };
  // A row with a paper opens it; one without opens what is in it.
  const [selected, setSelected] = useState<string | null>(null);
  const openEntry = (entry: Entry) => {
    const paper = primaryPaper(entryPapers(entry, byRow)) ?? entryPapers(entry, byRow).at(-1);
    if (paper) open(paper);
    else setSelected(entry.key);
  };
  const sheet = entries.find((entry) => entry.key === selected);
  const shownKey = shown ? JSON.stringify(shown) : null;
  const beside = shownKey ? entries.find((entry) => entryPapers(entry, byRow).some((paper) => JSON.stringify(paper.ref) === shownKey)) : undefined;
  const close = () => closeAddressPanel(router, href(null));

  const details: DetailsProps = {
    customerId, all: papers.papers, papers: byRow, mayRefund, onOpen: open, onRefund: refund, payerless, toPay: inToPay, busy, onTake: (target) => void take(target),
  };

  // Back from Checkout: the way back has been used.
  useEffect(() => { clearReturn(); }, []);
  // Old links to Balances and #packages land on that card.
  const toBalances = wantsPackages(params.get("tab"), typeof window === "undefined" ? "" : window.location.hash);
  // Below the list on a narrow tab, so again once what is above it has its height.
  const settled = !reading && !papers.loading && unpaid !== undefined;
  useEffect(() => {
    if (toBalances) document.getElementById("packages")?.scrollIntoView?.({ block: "start" });
  }, [toBalances, settled]);

  return (
    // Two columns by the room the tab has, not the screen's width: with today's list beside it there is less.
    <div className="@container min-w-0">
      <div className="mx-auto grid w-full max-w-6xl items-start gap-6 px-4 pb-8 sm:px-6 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:grid-rows-[auto_1fr] @3xl:gap-y-0">
        <div className="min-w-0 empty:hidden @3xl:col-start-1 @3xl:row-start-1 @3xl:mb-6">
          <ToPay customerId={customerId} unpaid={unpaid} papers={papers.papers} taxOn={access.customerSwitches?.tax === true} busy={busy}
            onTake={(target) => void take(target)} onOpen={open} onMade={(paper) => { toast.show(`${paper.documentNumber} is made.`); open({ ref: { documentId: paper.documentId } }); }} />
        </div>
        {/* Beside the list by the room the tab has; above it on a narrower one, so what they hold comes first. */}
        <div className="grid min-w-0 content-start gap-4 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1 @3xl:[&>:first-child]:border-t-0 @3xl:[&>:first-child]:pt-0">
          <InlineErrorBoundary resetKey={customerId} message="Couldn't load packages and vouchers.">
            <CustomerLedger customerId={customerId} visitPage canAdjust={unpaid?.adjustCredit === true} onSaved={toast.show} className={PART} />
          </InlineErrorBoundary>
          {access.customerSwitches?.tax ? (
            <InlineErrorBoundary resetKey={customerId} message="Couldn't load the companies.">
              <Companies customerId={customerId} onSaved={toast.show} />
            </InlineErrorBoundary>
          ) : null}
        </div>
        <div className="grid min-w-0 @3xl:col-start-1 @3xl:row-start-2">
          <section aria-labelledby="money-history" className="grid gap-3">
            <h2 id="money-history" className="text-lg font-semibold">Transactions</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="search" aria-label="Search transactions" placeholder="Search: number, service, date, amount" value={search} onChange={(event) => setSearch(event.target.value)} className="min-h-11 min-w-0 flex-1 basis-56" />
              <div className="w-36"><SelectField aria-label="Sort by" value={sort} onValueChange={(value) => setSort(value as Sort)} options={[...SORTS]} /></div>
            </div>
            <SegmentedTabs variant="pill" label="Show transactions" tabs={TRANSACTION_FILTERS} value={filter} onValueChange={setFilter} className="max-sm:flex-wrap max-sm:rounded-2xl" />
            {papers.error ? <p role="alert" className="text-sm">Couldn&apos;t load the receipts and invoices. Reload the page.</p> : null}
            {feed.error ? <p role="alert" className="text-sm">Couldn&apos;t load the transactions. Reload the page.</p>
              : reading ? <SkeletonRows label="Loading transactions" rows={4} />
              : !rows.length ? <EmptyState compact>{search.trim() ? "Nothing matches." : filter === "all" ? "No transactions yet." : "Nothing here for this filter."}</EmptyState>
              : <MoneyRows entries={rows} about={feed.about} papers={byRow} onOpen={openEntry} />}
            {feed.rows.some(otherCurrency) ? <p className="text-xs text-muted-foreground">Amounts in other currencies are shown in their own currency.</p> : null}
            {feed.partial ? <p className="text-xs text-muted-foreground">This history is too long to read in full, so some transactions or amounts may be missing.</p> : null}
            {wantsAll && feed.full && feed.hasMore ? <p className="text-xs text-muted-foreground">Looked through the latest {feed.rows.length}. Older ones aren&apos;t included.</p> : null}
            {!wantsAll && feed.hasMore ? <Button variant="ghost" className="min-h-11 -ml-4 justify-self-start" disabled={feed.loading} onClick={() => setShownPages(feed.pages.length + 1)}>Show older</Button> : null}
          </section>
        </div>
        {sheet && !shown ? <EntrySheet entry={sheet} about={feed.about} onClose={() => setSelected(null)} {...details} /> : null}
        {refunding ? <Refund customerId={customerId} source={refunding} onReceipt={receipt} onClose={refunded} /> : null}
        {shown ? (
          <InlineErrorBoundary key={openDoc} resetKey={openDoc ?? ""} message="This paper isn't open to you.">
            <PaperView customerId={customerId} paper={shown} onClose={close} history={papers.papers}
              actions={beside ? <EntryActions entry={beside} open={shown} {...details} /> : null}
              details={beside ? <EntryItems entry={beside} {...details} /> : null} />
          </InlineErrorBoundary>
        ) : null}
        <Toast {...toast} />
      </div>
    </div>
  );
}
