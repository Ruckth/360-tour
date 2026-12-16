import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { formatDate } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format/money";

/**
 * หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ), simplified. Payer and payee as frozen when
 * the statement was marked paid (the resort's name, address, tax ID and branch; the partner's full name,
 * tax ID and address), its running number (เลขที่) and the transfer date finance entered. Thai with
 * English, as the form is Thai. Printed with `window.print()`; only `.affiliate-print` prints.
 */

export type CertificateData = FunctionReturnType<typeof api.marketing.statements.portalPrintData>;

const INCOME: Record<CertificateData["payee"]["payee"], { th: string; en: string }> = {
  individual: { th: "ค่านายหน้า ตามมาตรา 40(2)", en: "Commission, section 40(2)" },
  company: { th: "ค่านายหน้า (นิติบุคคล)", en: "Commission (company)" },
  nonresident: { th: "ค่านายหน้า (ผู้ไม่มีถิ่นที่อยู่ในประเทศไทย)", en: "Commission (non-resident)" },
};

const groupedId = (digits: string) => (/^\d{13}$/.test(digits) ? `${digits[0]}-${digits.slice(1, 5)}-${digits.slice(5, 10)}-${digits.slice(10, 12)}-${digits[12]}` : digits);

function Party({ th, en, name, taxId, branch, address }: { th: string; en: string; name: string; taxId: string; branch?: string; address: string }) {
  return (
    <section className="grid gap-1 rounded-md border border-border p-3 text-xs">
      <p className="font-semibold">{th} <span className="font-normal text-muted-foreground">· {en}</span></p>
      <p className="text-sm font-medium">{name || "—"}</p>
      <p>เลขประจำตัวผู้เสียภาษีอากร · Tax ID <span className="font-mono">{taxId ? groupedId(taxId) : "—"}</span>{branch ? ` · สาขา ${branch}` : ""}</p>
      {address ? <p className="whitespace-pre-wrap text-muted-foreground">{address}</p> : null}
    </section>
  );
}

export function WithholdingCertificatePrint({ data, accountantNote = false }: { data: CertificateData; accountantNote?: boolean }) {
  const { statement, payer, payee } = data;
  const withholding = statement.withholding;
  const money = (satang: number) => formatMoney(satang, "THB", { decimals: "always" });
  const paid = statement.paidOn ?? statement.paidAt;
  const paidOn = paid ? formatDate(paid, { locale: "th" }) : "—";
  const income = INCOME[payee.payee];
  return (
    <article lang="th" className="affiliate-print grid gap-4 rounded-lg border border-border bg-background p-5 text-sm" data-testid="certificate-print">
      <header className="grid gap-0.5 text-center">
        <h1 className="text-base font-semibold">หนังสือรับรองการหักภาษี ณ ที่จ่าย</h1>
        <p className="text-xs text-muted-foreground">ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร · Withholding tax certificate</p>
        <p className="text-xs text-muted-foreground">เลขที่ · No. <span className="font-mono">{statement.certificateNo ?? statement.reference}</span></p>
      </header>
      <Party th="ผู้มีหน้าที่หักภาษี ณ ที่จ่าย" en="Payer" name={payer.name} taxId={payer.taxId} branch={payer.branch} address={payer.address} />
      <Party th="ผู้ถูกหักภาษี ณ ที่จ่าย" en="Payee" name={payee.legalName} taxId={payee.taxId} branch={payee.taxBranch} address={payee.address} />
      <p className="text-xs">แบบ · Form <span className="font-medium">{withholding?.form ?? "—"}</span></p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">ประเภทเงินได้ · Income</th>
              <th scope="col" className="py-2 pr-3 font-medium">วันที่จ่าย · Paid</th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">จำนวนเงินที่จ่าย · Amount</th>
              <th scope="col" className="py-2 text-right font-medium">ภาษีที่หัก · Tax withheld</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="py-2 pr-3">{income.th}<span className="block text-muted-foreground">{income.en}</span></td>
              <td className="py-2 pr-3 tabular-nums">{paidOn}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{money(statement.gross)}</td>
              <td className="py-2 text-right tabular-nums">{money(withholding?.amount ?? 0)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs">ผู้จ่ายเงิน: หัก ณ ที่จ่าย · Withheld at source</p>
      <div className="mt-6 grid justify-items-end gap-1 text-xs">
        <p>ลงชื่อ ...................................................... ผู้จ่ายเงิน</p>
        <p className="text-muted-foreground">Signed for the payer · {paidOn}</p>
      </div>
      {accountantNote ? (
        <p data-screen-only className="rounded-md border border-amber-600/40 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
          A simplified certificate. Check it with your accountant before you file the {withholding?.form ?? "return"} or hand it over.
        </p>
      ) : null}
    </article>
  );
}
