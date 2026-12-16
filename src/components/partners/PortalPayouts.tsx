import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { ArrowLeft, FileText, Wallet } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { ItemList, ItemRow, LoadingBlock, Notice } from "@/components/account/AccountParts";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { ButtonLink } from "@/components/ui/button";
import { StatStrip } from "@/components/ui/stat";
import { TransferSteps, type TransferStep } from "@/components/ui/transfer-steps";
import { formatDate, formatDateRange } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format/money";
import { AFFILIATE_PRINT_CSS, PrintBar, StatementPrint, type StatementPrintCopy } from "./StatementPrint";
import { WithholdingCertificatePrint } from "./WithholdingCertificatePrint";

/**
 * The partner's payouts. The open period so far, the latest statement as the steps of
 * its transfer (approved → tax withheld → sent → arrived; complete once the resort marks it paid) and
 * the earlier statements, each with its ใบแจ้งยอด and, when tax was withheld, its 50 ทวิ. The resort
 * transfers in its bank; this page only shows what it recorded. Thai first.
 */

type Payouts = FunctionReturnType<typeof api.marketing.statements.portalStatements>;
type Statement = Payouts["statements"][number];

const statementHref = (id: Id<"affiliateStatements">, certificate = false) =>
  certificate ? (`/partners/statement/${id}?doc=50` as const) : (`/partners/statement/${id}` as const);

export function PortalPayouts() {
  const t = useTranslations("Partners.payouts");
  const locale = useLocale();
  const data = useQuery(api.marketing.statements.portalStatements, {});
  const me = useQuery(api.marketing.partnerProfiles.me, {});
  const money = (satang: number) => formatMoney(satang, "THB", { locale, decimals: "always" });
  const date = (value: string | number) => formatDate(value, { locale });

  if (data === undefined) {
    return (
      <section aria-labelledby="partner-page-title">
        <h1 id="partner-page-title" className="mb-2 text-lg font-semibold">{t("title")}</h1>
        <LoadingBlock label={t("loading")} />
      </section>
    );
  }

  const [latest, ...past] = data.statements;
  return (
    <section aria-labelledby="partner-page-title" className="grid gap-5">
      <h1 id="partner-page-title" className="text-lg font-semibold">{t("title")}</h1>
      {!data.enabled ? <Notice>{t("unavailable")}</Notice> : null}

      {data.open ? (
        <section aria-labelledby="payouts-open" className="grid gap-2">
          <h2 id="payouts-open" className="text-sm font-semibold">{t("openTitle", { period: formatDateRange(data.open.periodFrom, data.open.periodTo, { locale }) })}</h2>
          <StatStrip
            items={[
              { label: t("soFar"), value: money(data.open.soFar), hint: data.open.minPayout ? t("openHint", { min: money(data.open.minPayout) }) : undefined },
              { label: t("closes"), value: date(data.open.closesOn) },
              { label: t("payBy"), value: date(data.open.payBy) },
            ]}
          />
        </section>
      ) : null}

      {data.enabled ? (
        <section aria-labelledby="payouts-latest" className="grid gap-3">
          <h2 id="payouts-latest" className="text-sm font-semibold">{t("latest")}</h2>
          {!latest ? (
            <ItemList>
              <ItemRow media={<Wallet className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />} title={t("noStatements")} detail={t("noStatementsDetail")} />
            </ItemList>
          ) : latest.status === "carried" ? (
            <Notice>{carriedNotice(latest, t, money, date)}</Notice>
          ) : (
            <div className="grid gap-3 rounded-lg border border-border bg-card p-4">
              <LatestTransfer statement={latest} name={me?.name} />
            </div>
          )}
          {latest ? <DocumentButtons statement={latest} /> : null}
        </section>
      ) : null}

      {past.length ? (
        <section aria-labelledby="payouts-past" className="grid gap-1">
          <h2 id="payouts-past" className="text-sm font-semibold">{t("past")}</h2>
          <ItemList>
            {past.map((statement) => (
              <ItemRow
                key={statement.statementId}
                href={statementHref(statement.statementId)}
                title={formatDateRange(statement.periodFrom, statement.periodTo, { locale })}
                detail={rowDetail(statement, t, date)}
                value={money(statement.status === "carried" ? statement.gross : statement.net)}
                testId="payout-row"
              />
            ))}
          </ItemList>
        </section>
      ) : null}
    </section>
  );
}

type Translate = ReturnType<typeof useTranslations<"Partners.payouts">>;
type Format = (value: number) => string;

/** The transfer date finance entered (older statements: when it was marked paid). */
const paidDate = (statement: Statement, date: (value: string | number) => string) => {
  const paid = statement.paidOn ?? statement.paidAt;
  return paid ? date(paid) : "—";
};

/** Why a statement wasn't paid: a minus from refunds, or under the minimum frozen when it closed (carried, or waiting). */
function carriedNotice(statement: Statement, t: Translate, money: Format, date: (value: string | number) => string) {
  if (statement.gross < 0) return t("rowCarriedMinus", { amount: money(-statement.gross) });
  const values = { amount: money(statement.gross), min: money(statement.minPayout) };
  return statement.carryOver ? t("carriedNotice", { ...values, date: statement.carriedTo ? date(statement.carriedTo) : "—" }) : t("waitNotice", values);
}

function rowDetail(statement: Statement, t: Translate, date: (value: string | number) => string) {
  if (statement.status === "paid") {
    const paid = t("rowPaid", { date: paidDate(statement, date) });
    return statement.transferRef ? `${paid} · ${t("rowRef", { ref: statement.transferRef })}` : paid;
  }
  if (statement.status === "carried") return t("rowCarried", { date: statement.carriedTo ? date(statement.carriedTo) : "—" });
  return t("rowToPay", { date: date(statement.payBy) });
}

/** The latest closed or paid statement as its transfer, in the partner's language. */
function LatestTransfer({ statement, name }: { statement: Statement; name?: string }) {
  const t = useTranslations("Partners.payouts");
  const brand = useTranslations("Partners.shell")("brand");
  const locale = useLocale();
  const money = (satang: number) => formatMoney(satang, "THB", { locale, decimals: "always" });
  const date = (value: string | number) => formatDate(value, { locale });
  const paid = statement.status === "paid";
  const withholding = statement.withholding;
  const payTo = statement.payTo ? `${statement.payTo.bank} ${statement.payTo.account}` : t("noPayTo");

  const steps: TransferStep[] = [
    { title: t("steps.approved"), detail: t("stepDetail.approved", { count: statement.lineCount, amount: money(statement.gross) }) },
    ...(withholding ? [{ title: t("steps.withheld", { amount: money(withholding.amount) }), detail: `${t(`payee.${withholding.payee}`)} · ${withholding.form}` }] : []),
    { title: t("steps.sent"), detail: paid ? t("stepDetail.sent", { date: paidDate(statement, date), to: payTo }) : t("stepDetail.payBy", { date: date(statement.payBy) }) },
    { title: t("steps.arrived"), detail: paid ? t("stepDetail.arrived") : undefined },
  ];

  return (
    <TransferSteps
      status={paid ? "completed" : "processing"}
      amount={statement.net}
      from={{ bank: brand }}
      to={statement.payTo ? { bank: statement.payTo.bank, account: statement.payTo.account, name } : { bank: t("noPayTo"), name }}
      steps={steps}
      done={paid ? steps.length : 1}
      note={t("note", { period: formatDateRange(statement.periodFrom, statement.periodTo, { locale }), count: statement.lineCount })}
      reference={statement.transferRef ?? statement.reference}
      footer={paid ? t("rowPaid", { date: paidDate(statement, date) }) : t("rowToPay", { date: date(statement.payBy) })}
      statusLabels={{ processing: t("status.processing"), completed: t("status.completed"), failed: t("status.failed") }}
      stepLabels={{ done: t("stepState.done"), active: t("stepState.active"), pending: t("stepState.pending"), failed: t("stepState.failed") }}
      locale={locale === "th" ? "th" : "en"}
    />
  );
}

function DocumentButtons({ statement }: { statement: Statement }) {
  const t = useTranslations("Partners.payouts");
  return (
    <div className="flex flex-wrap gap-2">
      <ButtonLink size="sm" variant="outline" href={statementHref(statement.statementId)}>
        <FileText className="size-4" aria-hidden="true" />{t("statement")}
      </ButtonLink>
      {statement.certificate ? (
        <ButtonLink size="sm" variant="outline" href={statementHref(statement.statementId, true)}>
          <FileText className="size-4" aria-hidden="true" />{t("certificate")}
        </ButtonLink>
      ) : null}
    </div>
  );
}

/** `/partners/statement/<id>`: the partner's own statement, or with `?doc=50` their 50 ทวิ, ready to print. */
export function PortalStatementDocument({ statementId, certificate }: { statementId: Id<"affiliateStatements">; certificate: boolean }) {
  const t = useTranslations("Partners.payouts");
  return (
    <section className="grid gap-4">
      <style>{AFFILIATE_PRINT_CSS}</style>
      <PrintBar
        print={t("print")}
        back={(
          <ButtonLink size="sm" variant="ghost" href="/partners/payouts">
            <ArrowLeft className="size-4" aria-hidden="true" />{t("back")}
          </ButtonLink>
        )}
      />
      <InlineErrorBoundary
        message={certificate ? t("noCertificate") : t("notFound")}
        resetKey={`${statementId}-${certificate}`}
        renderFallback={() => <Notice role="alert">{certificate ? t("noCertificate") : t("notFound")}</Notice>}
      >
        {certificate ? <PortalCertificate statementId={statementId} /> : <PortalStatement statementId={statementId} />}
      </InlineErrorBoundary>
    </section>
  );
}

function PortalStatement({ statementId }: { statementId: Id<"affiliateStatements"> }) {
  const t = useTranslations("Partners.payouts");
  const locale = useLocale();
  const data = useQuery(api.marketing.statements.portalStatement, { statementId });
  if (data === undefined) return <LoadingBlock label={t("loading")} />;
  return <StatementPrint data={data} copy={t.raw("doc") as StatementPrintCopy} locale={locale} />;
}

function PortalCertificate({ statementId }: { statementId: Id<"affiliateStatements"> }) {
  const t = useTranslations("Partners.payouts");
  const data = useQuery(api.marketing.statements.portalPrintData, { statementId });
  if (data === undefined) return <LoadingBlock label={t("loading")} />;
  return <WithholdingCertificatePrint data={data} />;
}
