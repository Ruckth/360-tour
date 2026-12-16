import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { ArrowLeft } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AFFILIATE_PRINT_CSS, PrintBar, STATEMENT_COPY_EN, StatementPrint } from "@/components/partners/StatementPrint";
import { WithholdingCertificatePrint } from "@/components/partners/WithholdingCertificatePrint";
import { Callout } from "../MarketingBits";

/**
 * The finance print view (owner and finance only). One statement, with its 50 ทวิ once
 * paid with tax withheld; `all` with `?period=` prints every statement of a run, one per page. The only
 * place full tax IDs and account numbers show in the admin.
 */
export function StatementPrintPage({ id, period }: { id: string; period: string | null }) {
  const back = (
    <ButtonLink size="sm" variant="ghost" href="/admin/marketing/affiliates?tab=payouts">
      <ArrowLeft className="size-4" aria-hidden="true" />Payouts
    </ButtonLink>
  );
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-4 px-4 py-4 sm:px-6">
      {/* A static stylesheet: nothing from the statement reaches it. */}
      <style>{AFFILIATE_PRINT_CSS}</style>
      <PrintBar back={back} print="Print or save PDF" />
      {id === "all" ? <RunStatements period={period} /> : <OneStatement statementId={id as Id<"affiliateStatements">} />}
    </div>
  );
}

function RunStatements({ period }: { period: string | null }) {
  const view = useQuery(api.marketing.statements.run, period ? { period } : {});
  if (view === undefined) return <Skeleton className="h-96 w-full" />;
  const rows = view.run?.rows.filter((row) => row.status !== "carried") ?? [];
  if (!rows.length) return <Callout title="No statements to print">This run has no statements to pay.</Callout>;
  return <>{rows.map((row) => <OneStatement key={row.statementId} statementId={row.statementId} />)}</>;
}

function OneStatement({ statementId }: { statementId: Id<"affiliateStatements"> }) {
  const data = useQuery(api.marketing.statements.printData, { statementId });
  if (data === undefined) return <Skeleton className="h-96 w-full" />;
  if (data === null) return <Callout tone="warning" title="Statement not found">It may have been removed. Go back to Payouts.</Callout>;
  const { account, ...statement } = data;
  return (
    <>
      <StatementPrint data={statement} copy={STATEMENT_COPY_EN} locale="en" />
      {account ? (
        <p className="text-xs text-muted-foreground print:hidden">
          Account for the transfer: {account.bank} <span className="font-mono">{account.account}</span>{account.name ? ` · ${account.name}` : ""}
        </p>
      ) : null}
      {data.statement.certificate && data.payee ? (
        <WithholdingCertificatePrint data={{ statement: data.statement, payer: data.payer, payee: data.payee }} accountantNote />
      ) : null}
    </>
  );
}
