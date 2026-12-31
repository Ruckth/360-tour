import type { AppHref } from "@/platform/href";
import { ArrowLeft, ChevronRight, Info, LogOut, MapPin, Shield, ShieldAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { SignOutButton } from "@clerk/tanstack-react-start";
import { Button, ButtonLink } from "@/components/ui/button";
import { releaseSession } from "@/lib/react/held-session";
import { useAdminBranch } from "./branch-context";
import { BranchStatePill } from "./branch-pills";

/** The full-page card the access gate shows instead of the admin. */
export function GateCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh grid-cols-1 place-items-center px-5 py-10">
      <section className="w-full min-w-0 max-w-md border border-border bg-card p-6 shadow-xl">
        <Shield aria-hidden="true" className="mb-5 h-8 w-8 text-gold-text" />
        <h1 className="font-serif text-3xl font-semibold">{title}</h1>
        <div className="mt-3 grid grid-cols-1 gap-4 text-sm leading-6 text-muted-foreground wrap-anywhere">{children}</div>
      </section>
    </div>
  );
}

/**
 * No admin access: a signed-in person without a role (or whose last branch was removed). Someone
 * who had access earlier in this session is told it changed. Sign out is the only action.
 */
export function NoAccessCard({ email, changed, expired = false }: { email: string | null; changed: boolean; /** Their invitation ran out before they signed in. */ expired?: boolean }) {
  const who = email ?? "This account";
  return (
    <GateCard title={expired ? "Your invitation expired" : changed ? "Your access has changed" : "No access"}>
      {expired ? (
        <p>{who} was invited, and the invitation ran out. Ask the owner to renew it in Settings › Team. Then open this page again.</p>
      ) : changed ? (
        <p>{who} no longer has admin access. Anything not yet saved on this device was not sent.</p>
      ) : (
        <p>{who} doesn’t have access to the admin.</p>
      )}
      {expired ? null : <p>If this looks wrong, ask the owner.</p>}
      <SignOutButton redirectUrl="/admin">
        <Button className="w-full" onClick={releaseSession}>
          <LogOut aria-hidden className="size-4" />
          Sign out
        </Button>
      </SignOutButton>
    </GateCard>
  );
}

/** Shares the authorized choices and branch-switch guard with the Stock workspace. */
export function BranchChoices() {
  const { branches, select } = useAdminBranch();
  return (
    <div className="grid gap-2" role="list">
      {branches.map((branch) => (
        <div role="listitem" key={branch.id}>
          <button
            type="button"
            onClick={() => void select(branch.id)}
            className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border bg-background px-4 py-3 text-left text-foreground transition-colors hover:border-gold/60 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MapPin aria-hidden className="size-5 shrink-0 text-gold-text" />
            <span className="grid min-w-0 flex-1 grid-cols-1 justify-items-start gap-1">
              <span className="text-[15px] font-semibold">{branch.name}</span>
              <BranchStatePill state={branch.state} className="max-w-full whitespace-normal" />
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** First visit with two or more branches and no valid saved choice: choose once. */
export function BranchChooser({ email }: { email: string | null }) {
  const { branches } = useAdminBranch();
  return (
    <GateCard title="Choose a branch to start">
      <p>
        You work at {branches.length} branches. Pick where to start. You can switch any time from the branch button in the
        sidebar or at the top of the screen.
      </p>
      <BranchChoices />
      <p className="text-xs">{email ? `Signed in as ${email}. ` : ""}We remember your choice on this device only.</p>
      <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Sign out</Button></SignOutButton>
    </GateCard>
  );
}

/** Shown above the page after the working branch was removed mid-session. */
export function BranchRevokedBanner() {
  const { revoked, dismissRevoked } = useAdminBranch();
  return (
    <div role="status" className={revoked ? "mx-auto w-full max-w-7xl px-3 pt-4 sm:px-6" : undefined}>
      {revoked ? <div className="relative flex w-full flex-wrap items-center gap-3 rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm text-foreground">
        <Info aria-hidden className="size-4 shrink-0 text-gold-text" />
        <p className="min-w-0 flex-1 basis-60 leading-relaxed wrap-anywhere">
          <strong className="font-semibold">{revoked.from ? `Your access to ${revoked.from} ended.` : "Your branch access ended."}</strong>
          {revoked.to ? ` You’re now working in ${revoked.to}.` : null}
          {revoked.discarded ? ` Unsaved changes${revoked.from ? ` for ${revoked.from}` : ""} were discarded.` : null}
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={dismissRevoked}>
          Dismiss
        </Button>
      </div> : null}
    </div>
  );
}

/** Once, after a link named a branch this person can't open: says which branch the page shows instead. */
export function BranchLinkRefusedBanner() {
  const { linkRefused, current } = useAdminBranch();
  return linkRefused && current ? <LinkRefusedNotice branchName={current.name} /> : null;
}

function LinkRefusedNotice({ branchName }: { branchName: string }) {
  const t = useTranslations("Commerce.stock.digest");
  const { dismissLinkRefused } = useAdminBranch();
  return (
    <div role="status" className="mx-auto w-full max-w-7xl px-3 pt-4 sm:px-6">
      <div className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-gold/40 bg-gold/10 px-4 py-2 text-sm text-foreground">
        <Info aria-hidden className="size-4 shrink-0 text-gold-text" />
        <p className="min-w-0 flex-1 basis-60 wrap-anywhere">{t("linkBranchRefused", { branch: branchName })}</p>
        <Button type="button" variant="ghost" size="sm" onClick={dismissLinkRefused}>
          {t("dismiss")}
        </Button>
      </div>
    </div>
  );
}

/** After a switch closed a record: one action switches back and reopens it. */
export function BranchReturnBanner() {
  const { returnTo, returnToPrevious, dismissReturn, revoked } = useAdminBranch();
  if (!returnTo || revoked) return null;
  return (
    <div role="status" className="mx-auto w-full max-w-7xl px-3 pt-4 sm:px-6">
      <div className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 px-4 py-2 text-sm text-foreground">
        <p className="min-w-0 flex-1 basis-60 wrap-anywhere">Switching branch closed the record you had open in {returnTo.name}.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void returnToPrevious()}>
          Back to {returnTo.name}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={dismissReturn}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** A page that stopped: one icon, what happened, and the ways on. */
export function StopCard({ icon: Icon, title, children, actions }: { icon: LucideIcon; title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div className="grid flex-1 place-items-center px-5 py-10">
      <section role="alert" className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-sm">
        <Icon aria-hidden="true" className="mb-4 size-6 text-muted-foreground" />
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">{children}</p>
        <div className="mt-5 flex flex-wrap gap-2">{actions}</div>
      </section>
    </div>
  );
}

/**
 * A record from a branch this person isn't assigned to. Fixed copy only: never the server's
 * message, the guest, an amount or a name.
 */
export function BranchForbiddenCard({ backHref, backLabel }: { backHref: AppHref; backLabel: string }) {
  return (
    <StopCard icon={ShieldAlert} title="You don’t have access to this branch’s records" actions={
      <ButtonLink href={backHref}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        {backLabel}
      </ButtonLink>
    }>
      This link opens a record from a branch you aren’t assigned to. Ask a company owner if you need it.
    </StopCard>
  );
}

/** `BRANCH_FORBIDDEN` from a branch check (`ConvexError` data, or its serialized message). */
export function isBranchForbidden(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const data: unknown = "data" in error ? error.data : undefined;
  if (data && typeof data === "object" && "code" in data && data.code === "BRANCH_FORBIDDEN") return true;
  return error instanceof Error && /"code"\s*:\s*"BRANCH_FORBIDDEN"/.test(error.message);
}
