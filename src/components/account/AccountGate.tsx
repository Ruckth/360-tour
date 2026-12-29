import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { resort } from "@/lib/data/resort-config";
import { useResortContact } from "@/components/global/ResortContact";
import { useAuth, useClerk } from "@clerk/tanstack-react-start";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { GuestContactChange } from "./GuestContactChange";
import { GuestEnrollment } from "./GuestSelfService";
import { LoadingBlock, Notice, PageTitle, SectionBoundary } from "./AccountParts";
import type { GuestAccount, UnlinkedAccount } from "./account-types";

/**
 * Every section reads the account link first. Only a linked guest reaches `children`, which hold
 * that section's private reads; unlinked guests see why, and what they can do about it.
 */
export function AccountGate({ children }: { children: (account: Extract<GuestAccount, { status: "linked" }>) => ReactNode }) {
  return (
    <SectionBoundary>
      <GateInner>{children}</GateInner>
    </SectionBoundary>
  );
}

function GateInner({ children }: { children: (account: Extract<GuestAccount, { status: "linked" }>) => ReactNode }) {
  const t = useTranslations("Account");
  const account = useQuery(api.pos.guestAccount.account, {});
  if (account === undefined) return <LoadingBlock label={t("loading")} />;
  if (account.status === "unlinked") return <Unlinked account={account} />;
  return <>{children(account)}</>;
}

function Unlinked({ account }: { account: UnlinkedAccount }) {
  const t = useTranslations("Account");
  const { email: contactEmail } = useResortContact();
  const locale = useLocale();
  const claim = useMutation(api.pos.guestAccount.claim);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GuestAccount | null>(null);
  // The live query re-renders the linked account; a refusal returns a different reason instead.
  const shown = result?.status === "unlinked" ? result : account;

  async function connect() {
    setPending(true);
    setError("");
    try {
      setResult(await claim({}));
    } catch {
      setError(t("claimFailed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid max-w-xl gap-4" data-testid="account-unlinked" data-reason={shown.reason}>
      <PageTitle sub={shown.email ? t("signedInAs", { email: shown.email }) : undefined}>{t(`unlinked.${shown.reason}.title`)}</PageTitle>
      <p className="text-sm leading-relaxed text-foreground">{t(`unlinked.${shown.reason}.body`, { resortName: resort.name })}</p>
      {shown.reason === "contact_changed" ? <GuestContactChange recovery /> : null}
      {shown.reason === "no_match" ? <GuestEnrollment /> : null}
      {shown.canClaim ? (
        <div className="grid gap-2">
          <Button type="button" className="min-h-11 justify-self-start" disabled={pending} onClick={() => void connect()}>
            {pending ? t("claiming") : t("claim")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("claimNote")}</p>
        </div>
      ) : null}
      {error ? <Notice tone="warn" role="alert">{error}</Notice> : null}
      <div className="flex flex-wrap gap-3">
        {shown.reason === "no_match" ? (
          <Button asChild className="min-h-11"><Link href={localizeHref("/booking", locale)}>{t("bookFirstStay")}</Link></Button>
        ) : null}
        {shown.reason === "email_unverified" ? <ManageSignIn /> : (
          <Button asChild variant="outline" className="min-h-11"><a href={`mailto:${contactEmail}`}>{t("contactResort")}</a></Button>
        )}
      </div>
    </div>
  );
}

/** Opens Clerk's own profile, where the guest verifies or changes their sign-in email. */
export function ManageSignIn({ label }: { label?: string }) {
  const t = useTranslations("Account");
  const clerk = useClerk();
  const { isLoaded } = useAuth();
  return (
    <Button type="button" variant="outline" className="min-h-11" disabled={!isLoaded} onClick={() => clerk.openUserProfile()}>
      {label ?? t("manageSignIn")}
    </Button>
  );
}
