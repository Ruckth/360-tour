import { useLocale, useTranslations } from "use-intl";
import { offerText, type Category, type FriendOffer as ProgrammeOffer, type ProgrammeSettings } from "convex/shared/referralProgram";
import { formatMoney } from "@/shared/format";

/**
 * The guest-facing words for a friend offer and the inviter's reward, from the
 * programme settings the backend sends (never hard-coded amounts). Money is integer satang.
 * The types are the programme's own (shared/referralProgram).
 */

type Invites = ProgrammeSettings["invites"];
export type InviteCategory = Category;
/** A friend offer as guests receive it: the programme's offer without its settings row id. */
export type FriendOffer = Omit<ProgrammeOffer, "id">;
export type InviteReward = Invites["reward"];
export type ShareLang = keyof Invites["message"];
export type ShareChannel = Invites["channels"][number];

/** The owner writes the share message in English, Thai and Chinese: other site languages send the English one. */
export const shareLang = (locale: string): ShareLang => (locale === "th" ? "th" : locale.startsWith("zh") ? "zh" : "en");

const percent = (bps: number) => `${bps / 100}%`;

/**
 * Fills the owner's share message; only these four placeholders exist. A message without
 * `{link}` gets the link on its own line: LINE and WhatsApp share text only, so the friend needs it there.
 */
export function fillShareMessage(template: string, values: { name: string; resort: string; offer: string; link: string }) {
  const filled = template
    .replaceAll("{name}", values.name)
    .replaceAll("{resort}", values.resort)
    .replaceAll("{offer}", values.offer)
    .replaceAll("{link}", values.link);
  return template.includes("{link}") ? filled : `${filled}\n${values.link}`;
}

/** The invite link as shown and shared: this site's origin plus `/i/<code>`. */
export function inviteLink(path: string) {
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}

/** The link without its scheme, for the link row. */
export const displayLink = (link: string) => link.replace(/^https?:\/\//, "");

/** Share targets for the enabled apps. Messenger's share link works on phones only. */
export function shareHref(channel: "line" | "whatsapp" | "messenger", message: string, link: string) {
  if (channel === "line") return `https://line.me/R/share?text=${encodeURIComponent(message)}`;
  if (channel === "whatsapp") return `https://wa.me/?text=${encodeURIComponent(message)}`;
  return `fb-messenger://share/?link=${encodeURIComponent(link)}`;
}

export function useInviteText() {
  const t = useTranslations("Invite");
  const locale = useLocale();
  const money = (satang: number) => formatMoney(satang, "THB", { locale });
  const amount = (benefit: FriendOffer["benefit"] | InviteReward) => (benefit.kind === "fixed" ? money(benefit.amount) : percent(benefit.bps));
  const minimum = (offer: FriendOffer) => ({
    minimum: offer.minimum.kind,
    nights: offer.minimum.kind === "nights" ? offer.minimum.nights : 0,
    spend: offer.minimum.kind === "spend" ? money(offer.minimum.amount) : "",
  });
  const list = (items: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
  return {
    money,
    list,
    /** "฿500 off a first stay of 2+ nights" */
    offer: (offer: FriendOffer) => t("offer", { amount: amount(offer.benefit), category: offer.category, ...minimum(offer) }),
    /** "฿500 off your first stay" */
    offerShort: (offer: FriendOffer) => t("offerShort", { amount: amount(offer.benefit), category: offer.category }),
    /** "Stays of 2 nights or more", or "" with no minimum. */
    offerCondition: (offer: FriendOffer) => (offer.minimum.kind === "none" ? "" : t("offerCondition", minimum(offer))),
    /** "฿500 resort credit" */
    reward: (reward: InviteReward) => (reward.kind === "fixed" ? t("rewardFixed", { amount: money(reward.amount) }) : t("rewardPercent", { percent: percent(reward.bps) })),
    /** "Give ฿500, get ฿500" */
    headline: (offers: readonly FriendOffer[], reward: InviteReward) => {
      const get = reward.kind === "fixed" ? money(reward.amount) : t("getPercent", { percent: percent(reward.bps) });
      return offers[0] ? t("headline", { give: amount(offers[0].benefit), get }) : t("headlineNoOffer", { get });
    },
    /** "spa and dining" */
    where: (categories: readonly InviteCategory[]) => list(categories.map((category) => t("category", { category }))),
    /** The offer as {offer} in the share message, in the message's language. */
    shareOffer: (offer: FriendOffer | undefined, lang: ShareLang) => {
      if (!offer) return "";
      // Thai and Chinese messages only go out on the Thai and Chinese sites, whose Invite text matches.
      return lang === "en" ? offerText({ id: "", ...offer }) : t("offer", { amount: amount(offer.benefit), category: offer.category, ...minimum(offer) });
    },
  };
}
