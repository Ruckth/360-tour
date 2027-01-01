import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Row } from '@/components/ui/layout/row';
import Link from '@/platform/link';
import { SelectField } from '@/components/ui/select-field';
import { costTotal, metricNames, type ProfitFilters, type ProfitMetric } from 'convex/shared/profitability';
import { formatMoney, formatNumber } from '@/shared/format';
import { ProfitWaterfall, ServiceBarKey, ServiceProfitBarList } from './ProfitVisuals';
import { money, type Report, type Href } from './report-model';

export function Overview({
  report,
  href,
  narrowed,
  openMonth,
}: {
  report: Report;
  href: Href;
  narrowed: boolean;
  openMonth?: (month: string) => void;
}) {
  const [sort, setSort] = useState('revenue');
  const breakdown = [...report.breakdown].sort((a, b) => {
    if (sort === 'missing') return b.missingCount - a.missingCount || a.name.localeCompare(b.name);
    if (sort === 'gross')
      return (b.gross ?? -Infinity) - (a.gross ?? -Infinity) || a.name.localeCompare(b.name);
    return b.revenue - a.revenue || a.name.localeCompare(b.name);
  });
  const s = report.summary;
  const grossMargin = s.gross !== null && s.coveredRevenue > 0 ? formatNumber(s.gross / s.coveredRevenue, { locale: 'en', style: 'percent', maximumFractionDigits: 1 }) : null;
  const financeCoverage = s.unmappedSpend
    ? formatMoney(s.unmappedSpend) + ' in campaign spend awaits classification'
    : report.missingMonths.length
      ? 'Awaiting monthly accounts'
      : null;
  const note: Record<ProfitMetric, string> = {
    revenue: s.missingCount
      ? formatMoney(s.coveredRevenue) +
        ' with complete costs · ' +
        formatMoney(s.revenue - s.coveredRevenue) +
        ' awaiting costs'
      : 'After VAT and refunds',
    gross:
      s.gross === null
        ? 'Awaiting service costs'
        : formatMoney(s.coveredRevenue) + ' revenue − ' + formatMoney(costTotal(s.costs)) + ' COGS',
    net: narrowed
      ? 'Shared expenses apply to all services'
      : (financeCoverage ??
        (s.missingCount ? 'Awaiting service costs' : 'After campaign spend, expenses and tax')),
    ltv: s.customerCount
      ? 'Lifetime service revenue ÷ ' +
        s.customerCount +
        (s.customerCount === 1 ? ' identified customer' : ' identified customers')
      : 'Requires an identified attendee',
    cac: narrowed
      ? 'Spend applies to the full service business'
      : (financeCoverage ??
        (s.newCount
          ? formatMoney(s.spend) + ' spend ÷ ' + s.newCount + (s.newCount === 1 ? ' new customer' : ' new customers')
          : 'No identified new customers in this period')),
  };

  // No box: the row's highlight alone holds a figure and its month buttons. Its inset reaches past the text, so the
  // figures stand on one edge with the page.
  const metricItem = (metric: ProfitMetric) => (
    <div className="-mx-4 -my-2 grid min-w-0 overflow-hidden rounded-lg">
      <Row
        variant="card"
        href={href(true, { metric, additional: null })}
        title={
          <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            {metricNames[metric]}
            <ArrowUpRight aria-hidden="true" size={14} className="shrink-0" />
          </span>
        }
        subtitle={
          <>
            <span
              className={
                'mt-1 block break-words font-semibold tracking-tight tabular-nums ' +
                (s[metric] === null ? 'text-lg text-muted-foreground' : 'text-xl sm:text-2xl text-foreground')
              }
            >
              {money(s[metric])}
            </span>
            <span className="mt-1 block leading-relaxed">
              {metric === 'gross' && s.gross !== null && s.missingCount > 0 && <b className="text-foreground">Partial · </b>}
              {note[metric]}
            </span>
          </>
        }
        controls={
          metric === 'net' && s.net === null && !narrowed && report.missingMonths.length > 0 ? (
            <ul aria-label="Unconfirmed monthly accounts" className="text-xs">
              {report.missingMonths.map((month) => (
                <li key={month}>
                  {openMonth ? (
                    <button
                      type="button"
                      className="min-h-9 text-primary underline pointer-coarse:min-h-11"
                      onClick={() => openMonth(month)}
                      aria-label={'Review monthly accounts for ' + month}
                    >
                      {month}
                    </button>
                  ) : (
                    <span>{month}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : null
        }
      />
    </div>
  );

  return (
    <>
      <section aria-label="Gross margin" className="grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-x-6 gap-y-3 lg:grid-cols-5">
        <div className="col-span-full grid content-start gap-1 py-2 lg:col-span-1 lg:border-e lg:border-border lg:pe-5">
          <h3 className="text-xs font-medium text-muted-foreground">Gross margin</h3>
          <p className="text-2xl font-semibold tabular-nums text-foreground">{grossMargin ?? '—'}</p>
          <p className="text-xs text-muted-foreground">{s.missingCount > 0 ? 'Costed records only' : 'After service costs'}</p>
          <Link
            href={href(true, { metric: 'gross', additional: null })}
            className="mt-0.5 inline-flex w-fit items-center gap-1 text-xs font-medium text-primary underline underline-offset-2 pointer-coarse:min-h-11"
          >
            Gross profit transactions
            <ArrowUpRight aria-hidden="true" size={14} className="shrink-0" />
          </Link>
        </div>
        {metricItem('revenue')}
        <div className="grid min-w-0 content-start gap-1 py-2">
          <h3 className="text-xs font-medium text-muted-foreground">Service COGS</h3>
          <strong
            className={
              'break-words font-semibold tracking-tight tabular-nums ' +
              (s.gross === null ? 'text-lg text-muted-foreground' : 'text-xl sm:text-2xl text-foreground')
            }
          >
            {money(s.gross === null ? null : costTotal(s.costs))}
          </strong>
          {s.missingCount > 0 ? (
            <Link
              className="inline-flex w-fit items-center text-xs font-medium text-primary underline pointer-coarse:min-h-11"
              href={href(true, {
                metric: 'gross',
                category: 'Awaiting cost',
                additional: null,
              })}
            >
              Review {s.missingCount} {s.missingCount === 1 ? 'record' : 'records'} missing costs
            </Link>
          ) : (
            <span className="text-xs text-muted-foreground">Staff, materials and tools</span>
          )}
        </div>
        {metricItem('gross')}
        {metricItem('net')}
      </section>

      <ProfitWaterfall report={report} narrowed={narrowed} href={href} />

      <section className="grid min-w-0 gap-2 border-t border-border pt-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Revenue and costs by service</h3>
            <p className="text-xs text-muted-foreground">
              {s.count} financial {s.count === 1 ? 'row' : 'rows'} · {s.customerCount} identified{' '}
              {s.customerCount === 1 ? 'customer' : 'customers'}
            </p>
          </div>
          {breakdown.length > 0 && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Sort services by
              <SelectField className="w-auto text-foreground" value={sort} onValueChange={setSort}
                options={[
                  { value: "revenue", label: "Revenue" },
                  { value: "gross", label: "Gross profit" },
                  { value: "missing", label: "Missing cost count" },
                ]}
              />
            </label>
          )}
        </header>
        {!breakdown.length ? (
          <p className="py-4 text-sm text-muted-foreground">No delivered services, fees or refunds match these filters.</p>
        ) : (
          <>
            <ServiceBarKey missing={breakdown.some((row) => row.missingCount > 0)} />
            <ServiceProfitBarList rows={breakdown} href={href} />
          </>
        )}
      </section>

      <section aria-label="Customer metrics" className="grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-x-6 gap-y-2 border-t border-border pt-4">
        {metricItem('ltv')}
        {metricItem('cac')}
        {s.anonymous > 0 && (
          <Link
            className="col-span-full inline-flex min-h-11 w-fit items-center text-sm text-primary underline"
            href={href(true, {
              metric: 'revenue',
              category: null,
              additional: JSON.stringify({
                join: 'and',
                rules: [{ field: 'attendee', operator: 'is', value: 'Unidentified' }],
              } satisfies ProfitFilters),
            })}
          >
            Review {s.anonymous} {s.anonymous === 1 ? 'record' : 'records'} without an identified attendee
          </Link>
        )}
      </section>
    </>
  );
}
