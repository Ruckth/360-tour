import type { Href } from "@/platform/href";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslations } from "use-intl";
import Link from "@/platform/link";
import type { BookingStatus } from "./account-types";

/** A section title with a hairline rule and an optional trailing note or action (preview `.sl`). */
export function SectionTitle({ id, as: Tag = "h2", children, extra }: { id: string; as?: "h2" | "h3"; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="mb-1 flex items-center gap-3">
      <Tag id={id} className="shrink-0 text-xs font-bold uppercase tracking-[0.16em] text-gold-text [&:lang(th)]:tracking-normal">{children}</Tag>
      <span className="h-px flex-1 bg-border" aria-hidden="true" />
      {extra}
    </div>
  );
}

export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <header className="mb-5 grid gap-1">
      <h1 className="font-serif text-3xl font-semibold text-foreground md:text-4xl">{children}</h1>
      {sub ? <p className="text-sm text-muted-foreground">{sub}</p> : null}
    </header>
  );
}

const rowBase = "flex min-h-14 w-full items-center gap-3 py-2.5 text-left";

/** One scannable row: title and detail on the left, a value on the right; a link when `href` is set. */
export function ItemRow({ href, title, detail, value, media, current, className, testId }: {
  href?: Href;
  title: ReactNode;
  detail?: ReactNode;
  value?: ReactNode;
  media?: ReactNode;
  current?: boolean;
  className?: string;
  testId?: string;
}) {
  const body = (
    <>
      {media}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-[15px] font-semibold text-foreground group-hover:underline group-hover:decoration-gold group-hover:underline-offset-4">{title}</span>
        {detail ? <span className="text-[13px] text-muted-foreground">{detail}</span> : null}
      </span>
      {value ? <span className="shrink-0 text-right text-[15px] font-semibold tabular-nums text-foreground">{value}</span> : null}
      {href ? <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
    </>
  );
  return (
    <li className={cn("border-t border-border first:border-t-0", className)} data-testid={testId}>
      {href ? (
        <Link href={href} aria-current={current ? "true" : undefined} className={cn(rowBase, "group rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}>
          {body}
        </Link>
      ) : (
        <div className={rowBase}>{body}</div>
      )}
    </li>
  );
}

export function ItemList({ children, label }: { children: ReactNode; label?: string }) {
  return <ul className="grid" aria-label={label}>{children}</ul>;
}

export function LoadingBlock({ lines = 3, label }: { lines?: number; label: string }) {
  return (
    <div role="status" className="grid gap-3 py-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, index) => <Skeleton key={index} className="h-12 w-full" />)}
    </div>
  );
}

/** A section whose read failed keeps the rest of the account usable and offers a retry. */
export function SectionBoundary({ children, resetKey }: { children: ReactNode; resetKey?: string }) {
  const t = useTranslations("Account");
  return (
    <InlineErrorBoundary message={t("loadFailed")} retryLabel={t("tryAgain")} resetKey={resetKey}>
      {children}
    </InlineErrorBoundary>
  );
}

/** Text inputs and selects on account forms: 44px tall, error border from aria-invalid. */
export const fieldClass = "min-h-11 w-full rounded-md border border-border bg-background px-3 text-[15px] text-foreground aria-[invalid=true]:border-destructive";

export function Notice({ tone = "info", children, role }: { tone?: "info" | "warn"; children: ReactNode; role?: "status" | "alert" }) {
  return (
    <div
      role={role}
      className={cn(
        "rounded-lg border px-3 py-2.5 text-sm leading-relaxed",
        tone === "warn" ? "border-amber-600/40 bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100" : "border-border bg-muted text-foreground",
      )}
    >
      {children}
    </div>
  );
}


const STATUS_CLASS: Record<BookingStatus, string> = {
  in_house: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100",
  in_progress: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100",
  ended: "bg-muted text-muted-foreground",
  no_show: "bg-muted text-muted-foreground",
  upcoming: "bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100",
  pending_payment: "bg-amber-100 text-amber-950 dark:bg-amber-900/50 dark:text-amber-100",
  completed: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground",
};

/** Status is always written out, never conveyed by color alone. */
export function StatusLabel({ status }: { status: BookingStatus }) {
  const t = useTranslations("Account");
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold", STATUS_CLASS[status])}>
      {t(`status.${status}`)}
    </span>
  );
}
