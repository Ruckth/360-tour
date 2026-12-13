import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { AlertTriangle, CheckCircle2, CircleAlert, Lock } from "lucide-react";
import { useState } from "react";
import { adminSettingsTabPath, adminStockPath, type AdminHref } from "@/components/admin/admin-routes";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { refusal, t } from "@/components/admin/checkout-rules/checkout-rules-copy";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useRouter } from "@/platform/navigation";

type Report = FunctionReturnType<typeof api.commerce.stock.goLiveChecks>;
type Check = Report["checks"][number];
type Branch = Report["branches"][number];
type SellMode = Branch["sellMode"];
type Products = "managers" | "everyone";

const g = (key: string, values?: Record<string, string | number>) => t(`stock.goLive.${key}`, values);
const MODES: SellMode[] = ["off", "warn", "block"];
const FIX_HREF: Record<Check["fix"]["kind"], AdminHref> = {
  checkoutRules: adminSettingsTabPath("checkoutRules"),
  stockRoles: adminStockPath("balances"),
  products: adminStockPath("products"),
  lots: adminStockPath("expansion"),
  openingStock: adminStockPath("balances"),
  costs: adminStockPath("purchasing"),
};

/**
 * The owner's go-live entry in the Stock header: "Set up stock selling" until stock selling is live,
 * then "{n} setup tips" while warnings remain. The button never waits on the checks: a failed read
 * shows inside the sheet, and a failed access read still leaves the button.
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
      {open ? <StockGoLiveSheet canStart onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function GoLiveEntryState({ setupButton, onOpen }: { setupButton: React.ReactNode; onOpen: () => void }) {
  const { current: branch } = useAdminBranch();
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  if (access === undefined) return null;
  return access.stockGoLive ? <SetupTips onOpen={onOpen} /> : setupButton;
}

/** After go-live: the warnings that remain, as a small link that opens the same sheet. */
function SetupTips({ onOpen }: { onOpen: () => void }) {
  const report = useQuery(api.commerce.stock.goLiveChecks, {});
  const tips = report?.checks.filter((check) => check.severity === "warning").length ?? 0;
  if (!tips) return null;
  return (
    <Button type="button" variant="ghost" size="sm" onClick={onOpen}>
      {g("tips", { count: tips })}
    </Button>
  );
}

/** One sheet: the checks on top, the start options below with their defaults, and one Start button. */
export function StockGoLiveSheet({ canStart, onClose }: { canStart: boolean; onClose: () => void }) {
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
        {canStart ? (
          <InlineErrorBoundary message={g("couldNotLoad")} retryLabel={g("tryAgain")}>
            <GoLiveBody onClose={onClose} />
          </InlineErrorBoundary>
        ) : (
          <>
            <Callout tone="info">{g("ownerOnly")}</Callout>
            <Button type="button" variant="outline" className="justify-self-start" onClick={onClose}>{g("close")}</Button>
          </>
        )}
      </div>
    </EditorSheet>
  );
}

function GoLiveBody({ onClose }: { onClose: () => void }) {
  const report = useQuery(api.commerce.stock.goLiveChecks, {});
  const goLive = useMutation(api.commerce.stock.goLive);
  const [key] = useState(() => `golive-${crypto.randomUUID()}`);
  const [modes, setModes] = useState<Partial<Record<Id<"branches">, SellMode>>>({});
  const [products, setProducts] = useState<Products>("managers");
  const [reason, setReason] = useState(t("sell.reasons.rehearsal"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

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
        <Callout tone="success" role="status" title={g("live", { state: t(`switches.${report.live.products}`) })}>
          <ul className="grid gap-0.5">
            {report.live.startModes.map((row) => (
              <li key={row.branchId}>{g("liveMode", { branch: nameOf(row.branchId), state: g(`modes.${row.sellMode}`) })}</li>
            ))}
          </ul>
        </Callout>
        <CheckGroup title={g("shouldFix")} checks={warnings} nameOf={nameOf} onNavigate={onClose} />
        <p className="text-xs text-muted-foreground">{g("liveHint")}</p>
        <Footer onClose={onClose} />
      </>
    );
  }

  const ready = blockers.length === 0;
  const modeOf = (branch: Branch) => modes[branch.branchId] ?? "warn";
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
      const code = refusal(err)?.code;
      setError(code === "go_live_blocked" ? g("blocked") : refusal(err)?.message ?? g("couldNotStart"));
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
                <ToggleGroup<SellMode> aria-label={g("startIn") + " · " + branch.name} value={modeOf(branch)} onValueChange={(mode) => setModes({ ...modes, [branch.branchId]: mode })} className="w-full">
                  {MODES.map((mode) => (
                    <ToggleGroupItem key={mode} value={mode} disabled={mode === "block" && !branch.blockUnlocked} className="min-h-10 flex-1 text-sm disabled:cursor-not-allowed disabled:opacity-45">
                      {g(`modes.${mode}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            ))}
          </div>
          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">{g("productSales")}</h3>
            <ToggleGroup<Products> aria-label={g("productSales")} value={products} onValueChange={setProducts} className="w-full">
              {(["managers", "everyone"] as const).map((option) => (
                <ToggleGroupItem key={option} value={option} className="min-h-10 flex-1 text-sm">{t(`switches.${option}`)}</ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">{t(`switches.${products}Help`)}</p>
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

function Footer({ onClose, hint, children }: { onClose: () => void; hint?: string | null; children?: React.ReactNode }) {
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
        {checks.map((check) => (
          <CheckRow key={`${check.id}:${check.branchId ?? ""}`} check={check} branch={nameOf(check.branchId)} action={<FixLink check={check} onNavigate={onNavigate} />} />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({ check, branch, action }: { check: Check; branch: string; action?: React.ReactNode }) {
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

/** What is wrong and where, in one title and one line. */
function checkText(check: Check, branch: string): { title: string; detail?: string } {
  const count = check.count ?? 0;
  const c = (key: string, values?: Record<string, string | number>) => g(`checks.${key}`, values);
  const failed = check.severity !== "ok";
  const unchecked = check.unchecked ? g("unchecked") : undefined;
  switch (check.id) {
    case "newPayments":
      return { title: c("newPayments"), detail: unchecked ?? (!failed ? undefined : count ? c("newPaymentsWaiting", { count }) : c("newPaymentsOff")) };
    case "stockLead":
      return { title: c("stockLead", { branch }), detail: unchecked ?? (failed ? c("stockLeadMissing", { branch }) : c("stockLeadCount", { count })) };
    case "activeProducts":
      return {
        title: check.atLeast ? c("activeProductsMore", { count }) : c("activeProducts", { count }),
        detail: unchecked ?? (failed ? c("activeProductsMissing") : undefined),
      };
    case "lotsMatch":
      return { title: c("lotsMatch", { branch }), detail: unchecked ?? (failed ? c("lotsMatchDiffer", { count }) : c("lotsMatchCount", { count })) };
    case "neverStocked":
      return failed
        ? { title: unchecked ? c("neverStockedNone", { branch }) : c("neverStocked", { branch, count }), detail: unchecked ?? c("neverStockedDetail") }
        : { title: c("neverStockedNone", { branch }) };
    case "noCost":
      return failed
        ? { title: unchecked ? c("noCostNone") : c("noCost", { count }), detail: unchecked ?? c("noCostDetail") }
        : { title: c("noCostNone") };
  }
}

/** One fix per problem, on the existing page; a branch's fix switches to that branch first. */
function FixLink({ check, onNavigate }: { check: Check; onNavigate: () => void }) {
  const { current, select } = useAdminBranch();
  const router = useRouter();
  async function go() {
    if (check.branchId && check.branchId !== current?.id && !(await select(check.branchId))) return;
    onNavigate();
    router.push(FIX_HREF[check.fix.kind]);
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => void go()}>
      {g(`fix.${check.fix.kind}`)}
    </Button>
  );
}
