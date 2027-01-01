import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useCommerceCopy } from "./commerce-copy";

/** A package's sessions by what became of them. Used ones and returned ones are left out where only the rest is drawn. */
export type DrawnSessions = { used?: number; paid?: number; goodwill?: number; returned?: number };

const KINDS = ["used", "paid", "goodwill", "returned"] as const;
type Kind = (typeof KINDS)[number];

const ring = <circle cx="7" cy="7" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.5" />;
/** Each kind has its own shape, so none needs its colour to be told apart. */
const MARK: Record<Kind, { shape: ReactNode; className: string; words: string }> = {
  used: { shape: ring, className: "text-muted-foreground", words: "packages.drawnUsed" },
  paid: { shape: <circle cx="7" cy="7" r="6.5" fill="currentColor" />, className: "text-foreground", words: "packages.drawnPaid" },
  goodwill: { shape: <path d="M7 0 14 7 7 14 0 7Z" fill="currentColor" />, className: "text-gold-text", words: "packages.drawnGoodwill" },
  returned: { shape: <>{ring}<path d="m3 11 8-8" stroke="currentColor" strokeWidth="1.5" /></>, className: "text-muted-foreground", words: "packages.drawnReturned" },
};
/** Up to here a session is a full dot (30 take two lines on a phone); more are drawn smaller, and a count this high only in words. */
const FULL_SIZE = 40, MOST_DRAWN = 300;

function Mark({ kind, small }: { kind: Kind; small?: boolean }) {
  return <svg aria-hidden viewBox="0 0 14 14" className={cn("shrink-0", small ? "size-2" : "size-3.5", MARK[kind].className)} data-session={kind}>{MARK[kind].shape}</svg>;
}

/** One dot for each session, its last day at the end of the row, and under it what each shape counts. */
export function SessionDots({ sessions, end, testId = "session-dots" }: { sessions: DrawnSessions; end?: string; testId?: string }) {
  const { t } = useCommerceCopy();
  const kinds = KINDS.flatMap((kind) => sessions[kind] ? [{ kind, count: sessions[kind] }] : []);
  const total = kinds.reduce((sum, { count }) => sum + count, 0);
  const small = total > FULL_SIZE;
  return (
    <div className="grid min-w-0 gap-2" data-testid={testId}>
      {total || end ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {total && total <= MOST_DRAWN ? (
            <div aria-hidden className={cn("flex min-w-0 flex-wrap", small ? "gap-0.5" : "gap-1")} data-session-row="">
              {kinds.flatMap(({ kind, count }) => Array.from({ length: count }, (_, index) => <Mark key={`${kind}:${index}`} kind={kind} small={small} />))}
            </div>
          ) : null}
          {end ? <p className="border-s-2 border-foreground ps-2 text-sm">{end}</p> : null}
        </div>
      ) : null}
      {total ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-session-words="">
          {kinds.map(({ kind, count }) => <li key={kind} className="flex items-center gap-1.5"><Mark kind={kind} /><span className="min-w-0">{t(MARK[kind].words, { count })}</span></li>)}
        </ul>
      ) : null}
    </div>
  );
}
