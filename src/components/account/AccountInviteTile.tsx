import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Gift } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { accountHref } from "@/lib/account/account-links";
import { useInviteText, type FriendOffer } from "@/lib/invite/invite-text";
import { useRouter } from "@/platform/navigation";
import { useAccountFrom } from "./AccountShell";
import { ItemList, ItemRow, Notice, SectionTitle } from "./AccountParts";
import { useMyInvite } from "./use-my-invite";

type Who = Extract<NonNullable<FunctionReturnType<typeof api.marketing.invites.mine>>, { enabled: true }>["terms"]["who"];
/** "Your turn" thanks the guest for what opened invites to them (settings `invites.who`). */
const YOUR_TURN = { stayed: "yourTurn", members: "yourTurnMember", tier: "yourTurnTier" } as const satisfies Record<Who, string>;

const GiftMark = () => (
  <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-navy text-gold"><Gift className="size-4" /></span>
);

/**
 * Invite friends on the account overview. With a link: the offer and how many friends
 * stayed, opening the tab. Allowed to invite but no link yet (after a first stay): "Your turn".
 * Nothing while guest invites are off, the guest may not invite, or the read failed.
 */
export function AccountInviteTile() {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const locale = useLocale();
  const from = useAccountFrom();
  const mine = useMyInvite();
  const friends = useQuery(api.marketing.invites.myFriends, mine?.enabled && mine.code ? {} : "skip");
  if (!mine?.enabled || !mine.eligible) return null;
  const headline = text.headline(mine.offers as FriendOffer[], mine.terms.reward);
  const stayed = friends?.friends.filter((friend) => friend.step === "stayed" || friend.step === "credit").length ?? 0;
  return (
    <section aria-labelledby="ov-invite">
      <SectionTitle id="ov-invite">{t("title")}</SectionTitle>
      {mine.code ? (
        <ItemList>
          <ItemRow
            testId="overview-invite"
            href={accountHref("invite", locale, from)}
            media={<GiftMark />}
            title={headline}
            detail={t("tileDetail", { count: stayed })}
          />
        </ItemList>
      ) : (
        <YourTurn name={mine.firstName} who={mine.terms.who} headline={headline} />
      )}
    </section>
  );
}

function YourTurn({ name, who, headline }: { name: string; who: Who; headline: string }) {
  const t = useTranslations("Invite");
  const locale = useLocale();
  const from = useAccountFrom();
  const router = useRouter();
  const ensure = useMutation(api.marketing.invites.ensureMine);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function start() {
    setPending(true);
    setFailed(false);
    try {
      await ensure({});
      router.push(accountHref("invite", locale, from));
    } catch {
      setFailed(true);
      setPending(false);
    }
  }
  return (
    <div className="grid gap-2" data-testid="overview-your-turn">
      <p className="pt-2 font-serif text-lg font-semibold leading-snug text-foreground">{t(YOUR_TURN[who], { name })}</p>
      <ItemList>
        <ItemRow
          media={<GiftMark />}
          title={headline}
          detail={t("yourTurnDetail")}
          value={<Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void start()}>{t("open")}</Button>}
        />
      </ItemList>
      {failed ? <Notice tone="warn" role="alert">{t("getLinkFailed")}</Notice> : null}
    </div>
  );
}
