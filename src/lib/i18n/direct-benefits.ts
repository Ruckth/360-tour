import { DIRECT_LATE_CHECKOUT_LOCAL, directLateCheckout, FREE_ARRIVAL_PICKUP_MIN_NIGHTS } from "convex/shared/guestPolicy";
import { hasOwnCancellationPolicy } from "convex/shared/siteSettings";
import { directBenefits, getPricingByPropertyId, type DirectBenefit } from "@/lib/data/pricing";
import { nonBlank, type PublicMessages } from "@/lib/i18n/public-content";

// Direct-booking perks, apart from public-content: that module is in the entry chunk every page loads,
// admin included, and only the guest pricing views and the server need these.

/** Fills `{name}` placeholders; the guest policy texts use plain values only. */
function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

/**
 * The live facts some perks depend on (publicProfile, W11). Unknown (still loading) means not shown:
 * late check-out needs the normal check-out time, the all-in claim the owner's confirmation.
 */
export type PerkFacts = { checkOutLocal?: string; allInRates?: boolean; cancellationText?: string | null };

function localizeBenefits(benefits: readonly DirectBenefit[], messages: PublicMessages, facts: PerkFacts): DirectBenefit[] {
  const text: Partial<Record<string, string>> = messages.GuestPolicy?.benefits ?? {};
  const late = facts.checkOutLocal ? directLateCheckout(facts.checkOutLocal) : null;
  const values = { nights: String(FREE_ARRIVAL_PICKUP_MIN_NIGHTS), time: late ?? DIRECT_LATE_CHECKOUT_LOCAL };
  return benefits
    .filter((benefit) => (benefit.key !== "lateCheckout" || late !== null) && (benefit.key !== "allInPrice" || facts.allInRates === true))
    .map((benefit) => {
      const template = benefit.key ? nonBlank(text[benefit.key]) : undefined;
      return { ...benefit, benefit: template ? fill(template, values) : benefit.benefit };
    });
}

/**
 * Direct-booking perks shared by every villa, under the same rules as the Terms and the concierge,
 * then the live cancellation rule: the owner's Settings text, word for word (it applies to every booking,
 * so it is not marked direct-only). The example text from the code is nobody's rule and is never listed.
 */
export function getLocalizedDirectBenefits(messages: PublicMessages, facts: PerkFacts = {}): DirectBenefit[] {
  const perks = localizeBenefits(directBenefits, messages, facts);
  return facts.cancellationText && hasOwnCancellationPolicy(facts.cancellationText) ? [...perks, { benefit: facts.cancellationText, directOnly: false }] : perks;
}

export function getLocalizedPricingByPropertyId(propertyId: string, messages: PublicMessages) {
  const pricing = getPricingByPropertyId(propertyId);
  return pricing ? { ...pricing, directBenefits: localizeBenefits(pricing.directBenefits, messages, {}) } : undefined;
}
