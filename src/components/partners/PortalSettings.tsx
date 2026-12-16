import { useRouter } from "@tanstack/react-router";
import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { PartnerPayee, PartnerPayoutMethod } from "convex/shared/partnerPayout";
import { thaiBank } from "convex/shared/partnerPayout";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { LoadingBlock } from "@/components/account/AccountParts";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { StackPanel, type StackPage } from "@/components/ui/stack-panel";
import { IdCardRead } from "./IdCardRead";
import { PARTNER_LOCALES, partnerLocaleOf, rememberPartnerLocale, type PartnerLocale } from "./partner-locale";
import { AcceptTerms, PartnerTermsText } from "./PartnerTerms";
import { METHOD_KINDS, PAYEES, PayoutForm, TaxForm } from "./PartnerSetupForms";
import { useShortDate } from "./portal-format";

type Open =
  | { kind: "payout"; method: PartnerPayoutMethod["kind"] }
  | { kind: "tax"; payee?: PartnerPayee }
  | { kind: "scan" }
  | { kind: "terms" };

/**
 * The partner's own details as phone settings. Each row opens its page
 * (StackPanel); a change opens its form in a bottom sheet, so the panel itself never sits in a dialog.
 * Numbers arrive masked from the server and stay masked here.
 */
export function PortalSettings() {
  const t = useTranslations("Partners");
  const s = useTranslations("Partners.settings");
  const setup = useTranslations("Partners.shell.setup");
  const me = useQuery(api.marketing.partnerProfiles.me, {});
  const terms = useQuery(api.marketing.portal.terms, {});
  const saveLocale = useMutation(api.marketing.partnerProfiles.setLocale);
  const router = useRouter();
  const locale = partnerLocaleOf(useLocale().slice(0, 2));
  const date = useShortDate();
  const [open, setOpen] = useState<Open | null>(null);
  const [failed, setFailed] = useState(false);
  if (me === undefined || terms === undefined) return <LoadingBlock label={t("shell.loading")} />;

  const close = () => setOpen(null);
  const payoutText = !me.payout ? s("notAdded")
    : me.payout.kind === "promptpay" ? `${setup("methods.promptpay")} ${me.payout.id}`
    : me.payout.kind === "bank" ? `${thaiBank(me.payout.bank)?.short ?? me.payout.bank} ${me.payout.accountNo}`
    : `Wise ${me.payout.email}`;
  const methods = METHOD_KINDS.filter((method) => terms.methods.includes(method));
  const outdated = terms.changed;
  // The ID card gives a person's number: offered only to individual payees (or before a payee is chosen).
  const canScan = !me.tax || me.tax.payee === "individual";

  async function chooseLanguage(next: PartnerLocale) {
    if (next === locale) return;
    setFailed(false);
    try {
      await saveLocale({ locale: next });
      rememberPartnerLocale(next);
      await router.invalidate();
    } catch {
      setFailed(true);
    }
  }

  const pages: Record<string, StackPage> = {
    root: {
      title: s("title"),
      sections: [
        {
          title: s("paid"),
          rows: [
            { id: "payout", label: s("payoutAccount"), detail: payoutText, to: "payout" },
            { id: "tax", label: s("taxId"), detail: me.tax?.taxId ?? s("notAdded"), to: "tax" },
            { id: "payee", label: s("payee"), detail: me.tax ? setup(`payees.${me.tax.payee}`) : s("notAdded"), to: "payee" },
          ],
          footer: s("paidFooter"),
        },
        {
          title: s("general"),
          rows: [
            { id: "lang", label: s("language"), detail: t(`shell.languages.${locale}`), to: "lang" },
            { id: "terms", label: s("terms"), detail: outdated ? s("termsNew") : `v${terms.version}`, to: "terms" },
          ],
        },
      ],
    },
    payout: {
      title: s("payoutAccount"),
      sections: [{
        rows: methods.map((method) => ({
          id: method,
          label: setup(`methods.${method}`),
          detail: me.payout?.kind === method ? payoutText : s(`methodDetail.${method}`),
          selected: me.payout?.kind === method,
          onSelect: () => setOpen({ kind: "payout", method }),
        })),
        footer: s("payoutFooter"),
      }],
    },
    tax: {
      title: s("taxId"),
      sections: [{
        rows: [
          ...(me.tax?.taxId ? [{ id: "number", label: me.tax.taxId, detail: s("saved") }] : []),
          ...(canScan ? [{ id: "scan", label: s("scan"), detail: s("scanDetail"), onSelect: () => setOpen({ kind: "scan" }) }] : []),
          { id: "type", label: s("type"), onSelect: () => setOpen({ kind: "tax" }) },
        ],
        footer: s("taxFooter"),
      }],
    },
    payee: {
      title: s("payee"),
      sections: [{
        rows: PAYEES.map((payee) => ({
          id: payee,
          label: setup(`payees.${payee}`),
          selected: me.tax?.payee === payee,
          // A new payee type needs the ID again (it is only ever sent back masked).
          onSelect: () => { if (me.tax?.payee !== payee) setOpen({ kind: "tax", payee }); },
        })),
        footer: s("taxFooter"),
      }],
    },
    lang: {
      title: s("language"),
      sections: [{
        rows: PARTNER_LOCALES.map((option) => ({
          id: option, label: t(`shell.languages.${option}`), selected: option === locale, onSelect: () => void chooseLanguage(option),
        })),
      }],
    },
    terms: {
      title: s("terms"),
      sections: [{
        rows: [
          ...(terms.accepted.version !== null && terms.accepted.at !== null
            ? [{ id: "accepted", label: s("termsAccepted", { version: terms.accepted.version, date: date(terms.accepted.at) }) }]
            : []),
          { id: "current", label: s("termsCurrent"), detail: `v${terms.version}`, onSelect: () => setOpen({ kind: "terms" }) },
        ],
        footer: outdated ? s("termsNew") : s("termsUpToDate"),
      }],
    },
  };

  const title = open?.kind === "payout" ? s("payoutAccount") : open?.kind === "scan" ? s("scanTitle")
    : open?.kind === "terms" ? s("terms") : s("taxId");
  return (
    <section aria-label={s("title")} className="grid gap-2">
      <StackPanel pages={pages} root="root" copy={{ back: (page) => s("back", { title: page }) }} className="rounded-lg border border-border" />
      {failed ? <p role="alert" className="text-sm text-destructive">{t("shell.reasons.error")}</p> : null}
      <Sheet open={open !== null} onOpenChange={(next) => { if (!next) close(); }}>
        <SheetContent side="bottom" header={<SheetTitle>{title}</SheetTitle>} className="mx-auto max-w-lg">
          {open?.kind === "payout" ? <PayoutForm key={open.method} current={me.payout} methods={methods} kind={open.method} onDone={close} />
            : open?.kind === "tax" ? <TaxForm current={me.tax} payee={open.payee} onDone={close} />
            : open?.kind === "scan" ? <IdCardRead current={me.tax} onDone={close} onType={() => setOpen({ kind: "tax" })} />
            : open?.kind === "terms" ? (outdated ? <AcceptTerms terms={terms} /> : <PartnerTermsText terms={terms} />)
            : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}
