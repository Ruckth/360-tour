import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "use-intl";
import { AccountGate } from "./AccountGate";
import { LoadingBlock, Notice, PageTitle, SectionBoundary } from "./AccountParts";

/**
 * Affiliates PR4 stub of My account › Invite friends. The heading alone while guest invites are off;
 * otherwise the guest's link, or a button that makes it. PR8 replaces this component with the full tab.
 */
export function AccountInvite() {
  return <AccountGate>{() => <SectionBoundary><InviteBody /></SectionBoundary>}</AccountGate>;
}

function InviteBody() {
  const t = useTranslations("Account");
  const invite = useQuery(api.marketing.invites.mine, {});
  const ensure = useMutation(api.marketing.invites.ensureMine);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (invite === undefined) return <LoadingBlock label={t("loading")} />;

  async function create() {
    setPending(true);
    setError("");
    try {
      await ensure({});
    } catch {
      setError(t("inviteCreateFailed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid max-w-xl gap-4" data-testid="account-invite">
      <PageTitle>{t("inviteTitle")}</PageTitle>
      {invite?.enabled && invite.path ? (
        <a className="font-mono text-lg text-primary underline-offset-4 hover:underline" href={invite.path}>{invite.code}</a>
      ) : invite?.enabled && invite.eligible ? (
        <Button type="button" className="justify-self-start" disabled={pending} onClick={() => void create()}>{t("inviteCreate")}</Button>
      ) : null}
      {error ? <Notice tone="warn" role="alert">{error}</Notice> : null}
    </div>
  );
}
