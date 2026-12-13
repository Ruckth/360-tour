import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { AlertTriangle, CheckCircle2, CircleAlert, Lock } from "lucide-react";
import { useState, type ReactNode } from "react";
import { adminSettingsTabPath, adminStockPath } from "@/components/admin/admin-routes";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { refusal, refusalText as settingsRefusalText, t, when } from "@/components/admin/checkout-rules/checkout-rules-copy";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { useStaffAccess } from "@/components/admin/staff-access";
import { commerceRefusal, refusalText as commerceRefusalText } from "@/components/checkout/commerce-refusals";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import type { CommerceCopy } from "@/components/checkout/types";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { withSearch, type AppHref } from "@/platform/href";
import { useRouter } from "@/platform/navigation";

type Report = FunctionReturnType<typeof api.commerce.stock.goLiveChecks>;
type Check = Report["checks"][number];
type Branch = Report["branches"][number];
type SellMode = Branch["sellMode"];
type Products = "managers" | "everyone";

const g = (key: string, values?: Record<string, string | number>) => t(`stock.goLive.${key}`, values);
const MODES: SellMode[] = ["off", "warn", "block"];
/** The same mode names as the Stock header chip. */
const modeName = (mode: SellMode) => t(`stock.mode.${mode}`);
const COPY: CommerceCopy = { t: t as CommerceCopy["t"], money: (satang) => formatMoney(satang), date: (at) => staffDate(at) };

/** A refusal from goLive in words: go-live's own codes, the settings edit's, then the shared commerce ones. */
function goLiveRefusalText(err: unknown): string {
  switch (refusal(err)?.code) {
    case "go_live_blocked": return g("blocked");
    case "go_live_branches": return g("refusals.branchesChanged");
    case "already_live": return g("refusals.alreadyLive");
    case "STALE_STOCK_POLICY": return g("refusals.stalePolicy");
    case "PRODUCT_SEARCH_NOT_READY": return g("checks.productSearchMissing");
    case "STALE_ADJUSTMENT_REVISION": case "PAYMENT_ROLLOUT_PENDING": case "ADJUSTMENT_KEY_CONFLICT": return settingsRefusalText(err);
  }
  const shared = commerceRefusal(err);
  return shared ? commerceRefusalText(shared, COPY) : g("couldNotStart");
}
/** Where each problem is fixed. There is no link that opens the stock roles sheet itself: it opens from Balances. */
export const GO_LIVE_FIX_HREF: Record<Check["fix"]["kind"], AppHref> = {
  branches: adminSettingsTabPath("branches"),
  checkoutRules: adminSettingsTabPath("checkoutRules"),
  stockRoles: adminStockPath("balances"),
  products: adminStockPath("products"),
  lots: withSearch(adminStockPath("expansion"), "view=lots"),
  openingStock: adminStockPath("balances"),
  costs: withSearch(adminStockPath("purchasing"), "tab=receipts"),
};

/**
 * The owner's go-live entry in the Stock header: "Set up stock selling" until stock selling is live,
 * then a plain "Setup tips" link. Neither waits on the checks, which load only while the sheet is open:
 * the button shows while access loads and if its read fails.
 */
export function StockGoLiveEntry() {
  const { capabilities } = useStaffAccess();
  const [open, setOpen] = useState(false);
  if (!capabilities.manageTeam) return null;
  const setupButton = <Button type="button" size="sm" onClick={() => setOpen(true)}>{g("open")}</Button>;
  return (
    <>
      <InlineErrorBoundary message="" renderFallback={() => setupButton}>
        <GoLiveEntryState setupButton={setupButton} onOpen={() => setOpen(true)} />
      </InlineErrorBoundary>
      {open ? <StockGoLiveSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function GoLiveEntryState({ setupButton, onOpen }: { setupButton: ReactNode; onOpen: () => void }) {
  const { current: branch } = useAdminBranch();
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  if (!access?.stockGoLive) return setupButton;
  return <Button type="button" variant="ghost" size="sm" onClick={onOpen}>{g("setupTips")}</Button>;
}

/** One sheet: the checks on top, the start options below with their defaults, and one Start button. */
export function StockGoLiveSheet({ onClose }: { onClose: () => void }) {
  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>{g("open")}</SheetTitle>
          <SheetDescription className="sr-only">{g("checking")}</SheetDescription>
        </>
      }
    >
      <div className="grid gap-5 overflow-y-auto px-5 py-4 sm:px-6" data-testid="go-live-sheet">
        <InlineErrorBoundary message={g("couldNotLoad")} retryLabel={g("tryAgain")}>
          <GoLiveBody onClose={onClose} />
        </InlineErrorBoundary>
      </div>
    </EditorSheet>
  );
}

/** The revisions the start options were last shown against. */
type Seen = { settings: number; branches: Record<string, number> };
const seenOf = (report: Report): Seen => ({
  settings: report.settingsRevision, branches: Object.fromEntries(report.branches.map((branch) => [branch.branchId, branch.policyRevision])),
});
const sameSeen = (a: Seen, b: Seen) => a.settings === b.settings && JSON.stringify(a.branches) === JSON.stringify(b.branches);

function GoLiveBody({ onClose }: { onClose: () => void }) {
  const report = useQuery(api.commerce.stock.goLiveChecks, {});
  const goLive = useMutation(api.commerce.stock.goLive);
  const [key] = useState(() => `golive-${crypto.randomUUID()}`);
  // Each choice keeps the revision it was made against; once that revision moves, the server's value shows again.
  const [modes, setModes] = useState<Partial<Record<Id<"branches">, { mode: SellMode; revision: number }>>>({});
  const [productsChoice, setProductsChoice] = useState<{ level: Products; revision: number } | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [changed, setChanged] = useState(false);
  const [reason, setReason] = useState(t("sell.reasons.rehearsal"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (report !== undefined) {
    const next = seenOf(report);
    if (!seen || !sameSeen(seen, next)) {
      if (seen) setChanged(true);
      setSeen(next);
    }
  }

  if (report === undefined) {
    return (
      <>
        <p role="status" className="text-sm text-muted-foreground">{g("checking")}</p>
        <Footer onClose={onClose}><Button type="button" disabled>{g("start", { state: t("switches.managers") })}</Button></Footer>
      </>
    );
  }

  const blockers = report.checks.filter((check) => check.severity === "blocker");
  const warnings = report.checks.filter((check) => check.severity === "warning");
  const passed = report.checks.filter((check) => check.severity === "ok");
  const nameOf = (branchId?: Id<"branches">) => report.branches.find((branch) => branch.branchId === branchId)?.name ?? "";

  if (report.live) {
    return (
      <>
        <section aria-label={g("history")} className="grid gap-1 rounded-lg border border-border px-3 py-2.5 text-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g("history")}</h3>
          <p>{g("historyLine", { date: when(report.live.at), state: t(`switches.${report.live.products}`) })}</p>
          <ul className="grid gap-0.5 text-muted-foreground">
            {report.live.startModes.map((row) => (
              <li key={row.branchId}>{g("liveMode", { branch: nameOf(row.branchId) || row.branchId, state: modeName(row.sellMode) })}</li>
            ))}
          </ul>
        </section>
        <p className="text-sm font-medium" data-testid="go-live-products-now">{g("productsNow", { state: t(`switches.${report.products}`) })}</p>
        {warnings.length
          ? <CheckGroup title={g("shouldFix")} checks={warnings} nameOf={nameOf} onNavigate={onClose} />
          : <p className="text-sm text-muted-foreground">{g("noTips")}</p>}
        <p className="text-xs text-muted-foreground">{g("liveHint")}</p>
        <Footer onClose={onClose} />
      </>
    );
  }

  const ready = blockers.length === 0;
  // Every branch starts in Warn unless the owner picks another mode against the branch's current revision.
  const modeOf = (branch: Branch): SellMode => {
    const choice = modes[branch.branchId];
    return choice && choice.revision === branch.policyRevision ? choice.mode : "warn";
  };
  // Go-live never lowers Products: the choice starts at the current level, and nothing below it is offered.
  const productsLocked = report.products === "everyone";
  const products: Products = productsLocked ? "everyone"
    : productsChoice && productsChoice.revision === report.settingsRevision ? productsChoice.level : "managers";

  async function start() {
    if (!report || !reason.trim()) return;
    setSaving(true);
    setError("");
    try {
      await goLive({
        key, settingsRevision: report.settingsRevision, products, reason: reason.trim(),
        startModes: report.branches.map((branch) => ({ branchId: branch.branchId, expectedRevision: branch.policyRevision, sellMode: modeOf(branch) })),
      });
    } catch (err) {
      setError(goLiveRefusalText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <p className="text-sm font-semibold" data-testid="go-live-summary">
        {ready ? g("summaryReady", { count: warnings.length }) : g("summaryBlocked", { count: blockers.length })}
      </p>
      <CheckGroup title={g("mustFix")} checks={blockers} nameOf={nameOf} onNavigate={onClose} />
      <CheckGroup title={g("shouldFix")} checks={warnings} nameOf={nameOf} onNavigate={onClose} />
      {passed.length ? (
        <Disclosure label={g("passed", { count: passed.length })} data-testid="go-live-passed">
          <ul className="grid gap-1.5">
            {passed.map((check) => <CheckRow key={`${check.id}:${check.branchId ?? ""}`} check={check} branch={nameOf(check.branchId)} />)}
          </ul>
        </Disclosure>
      ) : null}

      {ready ? (
        <section aria-label={g("startIn")} className="grid gap-4 border-t border-border pt-4" data-testid="go-live-options">
          {changed ? <Callout tone="warning" role="status">{g("changedElsewhere")}</Callout> : null}
          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">{g("startIn")}</h3>
            {report.branches.map((branch) => (
              <div key={branch.branchId} className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center">
                <div className="min-w-0">
                  <p className="text-sm font-medium break-words">{branch.name}</p>
                  {branch.blockUnlocked ? null : (
                    <p className="flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3" />{g("blockLocked")}</p>
                  )}
                </div>
                <ToggleGroup<SellMode>
                  aria-label={`${g("startIn")} · ${branch.name}`}
                  value={modeOf(branch)}
                  onValueChange={(mode) => setModes({ ...modes, [branch.branchId]: { mode, revision: branch.policyRevision } })}
                  className="w-full"
                >
                  {MODES.map((mode) => (
                    <ToggleGroupItem key={mode} value={mode} disabled={mode === "block" && !branch.blockUnlocked} className="min-h-10 flex-1 text-sm disabled:cursor-not-allowed disabled:opacity-45">
                      {modeName(mode)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            ))}
          </div>
          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">{g("productSales")}</h3>
            <ToggleGroup<Products>
              aria-label={g("productSales")}
              value={products}
              onValueChange={(level) => setProductsChoice({ level, revision: report.settingsRevision })}
              className="w-full"
            >
              {(["managers", "everyone"] as const).map((option) => (
                <ToggleGroupItem key={option} value={option} disabled={productsLocked && option !== "everyone"} className="min-h-10 flex-1 text-sm disabled:cursor-not-allowed disabled:opacity-45">
                  {t(`switches.${option}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {productsLocked ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {g("productsLocked", { state: t("switches.everyone") })}
                <FixLink check={{ fix: { kind: "checkoutRules" } }} onNavigate={onClose} />
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">{t(`switches.${products}Help`)}</p>
            )}
          </div>
          <ReasonField value={reason} onChange={setReason} label={t("rules.reason")} chips={[t("sell.reasons.rehearsal"), t("sell.reasons.goLive")]} />
          <p className="text-xs text-muted-foreground">{g("lowerLater")}</p>
        </section>
      ) : null}

      {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
      <Footer onClose={onClose} hint={ready ? (warnings.length ? g("warningsDontBlock") : null) : g("fixFirst", { count: blockers.length })}>
        <Button type="button" disabled={!ready || saving || !reason.trim()} onClick={() => void start()}>
          {g("start", { state: t(`switches.${products}`) })}
        </Button>
      </Footer>
    </>
  );
}

function Footer({ onClose, hint, children }: { onClose: () => void; hint?: string | null; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
      {hint ? <p className="mr-auto text-xs text-muted-foreground">{hint}</p> : null}
      <Button type="button" variant="outline" onClick={onClose}>{children ? t("rules.cancel") : g("close")}</Button>
      {children}
    </div>
  );
}

function CheckGroup({ title, checks, nameOf, onNavigate }: { title: string; checks: Check[]; nameOf: (id?: Id<"branches">) => string; onNavigate: () => void }) {
  if (!checks.length) return null;
  return (
    <section aria-label={title} className="grid gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      <ul className="grid gap-2">
        {/* The search backfill finishes on its own: there is nothing to fix by hand. */}
        {checks.map((check) => (
          <CheckRow key={`${check.id}:${check.branchId ?? ""}`} check={check} branch={nameOf(check.branchId)} action={check.id === "productSearch" ? null : <FixLink check={check} onNavigate={onNavigate} />} />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({ check, branch, action }: { check: Check; branch: string; action?: ReactNode }) {
  const { title, detail } = checkText(check, branch);
  const Icon = check.severity === "ok" ? CheckCircle2 : check.severity === "blocker" ? CircleAlert : AlertTriangle;
  return (
    <li className={cn("flex flex-wrap items-start gap-x-3 gap-y-1 text-sm", check.severity !== "ok" && "rounded-lg border border-border px-3 py-2.5")} data-testid={`check-${check.id}`}>
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", check.severity === "ok" ? "text-emerald-600" : check.severity === "blocker" ? "text-destructive" : "text-amber-600")} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-medium break-words">{title}</p>
        {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      {action}
    </li>
  );
}

/** What is wrong and where, in one title and one line. A check that couldn't finish gets a neutral title. */
function checkText(check: Check, branch: string): { title: string; detail?: string } {
  const count = check.count ?? 0;
  const c = (key: string, values?: Record<string, string | number>) => g(`checks.${key}`, values);
  const failed = check.severity !== "ok";
  if (check.unchecked) {
    const neutral: Record<Check["id"], string> = {
      sellingBranch: c("sellingBranch"), newPayments: c("newPayments"), productSearch: c("productSearch"),
      stockLead: c("stockLead", { branch }), activeProducts: c("activeProductsUnchecked"), lotsMatch: c("lotsMatchUnchecked", { branch }),
      neverStocked: c("neverStockedUnchecked", { branch }), noCost: c("noCostUnchecked"),
    };
    return { title: neutral[check.id], detail: g("unchecked") };
  }
  switch (check.id) {
    case "sellingBranch":
      return { title: c("sellingBranch"), detail: failed ? c("sellingBranchMissing") : undefined };
    case "newPayments":
      return {
        title: c("newPayments"),
        detail: !failed ? undefined : count ? c(check.atLeast ? "newPaymentsWaitingMore" : "newPaymentsWaiting", { count }) : c("newPaymentsOff"),
      };
    case "productSearch":
      return { title: c("productSearch"), detail: failed ? c("productSearchMissing") : undefined };
    case "stockLead":
      return { title: c("stockLead", { branch }), detail: failed ? c("stockLeadMissing", { branch }) : c("stockLeadCount", { count }) };
    case "activeProducts":
      return {
        title: check.atLeast ? c("activeProductsMore", { count }) : c("activeProducts", { count }),
        detail: failed ? c("activeProductsMissing") : undefined,
      };
    case "lotsMatch":
      return { title: c("lotsMatch", { branch }), detail: failed ? c("lotsMatchDiffer", { count }) : c("lotsMatchCount", { count }) };
    case "neverStocked":
      return failed ? { title: c("neverStocked", { branch, count }), detail: c("neverStockedDetail") } : { title: c("neverStockedNone", { branch }) };
    case "noCost":
      return failed ? { title: c("noCost", { count }), detail: c("noCostDetail") } : { title: c("noCostNone") };
  }
}

/** One fix per problem, on the existing page; a branch's fix switches to that branch first. */
function FixLink({ check, onNavigate }: { check: Pick<Check, "branchId" | "fix">; onNavigate: () => void }) {
  const { current, select } = useAdminBranch();
  const router = useRouter();
  async function go() {
    if (check.branchId && check.branchId !== current?.id && !(await select(check.branchId))) return;
    onNavigate();
    router.push(GO_LIVE_FIX_HREF[check.fix.kind]);
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => void go()}>
      {g(`fix.${check.fix.kind}`)}
    </Button>
  );
}
