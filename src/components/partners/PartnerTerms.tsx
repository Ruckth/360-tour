import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { errorText } from "@/shared/format/errors";
import { baht, useRatesLine } from "./portal-format";

export type PortalTerms = FunctionReturnType<typeof api.marketing.portal.terms>;

/**
 * The programme's partner terms in force now, in the partner's language: rates, the
 * click window, hold, payday and minimum payout. The version shown is the one Accept records.
 */
export function PartnerTermsText({ terms }: { terms: PortalTerms }) {
  const t = useTranslations("Partners.settings");
  const rates = useRatesLine()(terms.rates);
  const lines = [
    // With the programme switched off nothing is paid, so no rate is promised.
    !terms.programme ? t("termsProgrammeOff") : rates ? t("termsRates", { rates }) : t("termsNoRates"),
    terms.basis === "net" ? t("termsBasisNet") : t("termsBasisGross"),
    terms.minBooking > 0 ? t("termsMinBooking", { amount: baht(terms.minBooking) }) : null,
    t("termsClick", { days: terms.clickDays }),
    t("termsHold", { days: terms.holdDays }),
    terms.schedule === "monthly" ? t("termsPaydayMonthly", { day: terms.payday }) : t("termsPaydayBiweekly"),
    terms.minPayout > 0 ? t("termsMinPayout", { amount: baht(terms.minPayout) }) : null,
    t("termsPrivacy"),
  ].filter((line): line is string => line !== null);
  return (
    <div className="grid gap-2 text-sm leading-relaxed" data-testid="partner-terms-text">
      <p className="font-semibold">{t("termsTitle", { version: terms.version })}</p>
      <ul className="m-0 grid list-disc gap-1 ps-5 text-muted-foreground">
        {lines.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <p className="text-xs text-muted-foreground">{t("termsContact")}</p>
    </div>
  );
}

/** The terms and Accept, which records exactly the version shown; a changed version is refused and re-read. */
export function AcceptTerms({ terms }: { terms: PortalTerms }) {
  const t = useTranslations("Partners");
  const accept = useMutation(api.marketing.partnerProfiles.acceptTerms);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setPending(true);
    setError(null);
    try {
      await accept({ termsVersion: terms.version });
    } catch (err) {
      setError(errorText(err, t("shell.reasons.error")));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="grid gap-3">
      <PartnerTermsText terms={terms} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button size="sm" className="justify-self-start" disabled={pending} onClick={() => void submit()}>
        {pending ? t("terms.accepting") : t("terms.accept")}
      </Button>
    </div>
  );
}
