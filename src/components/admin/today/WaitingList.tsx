import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import type { Job, Waiting } from "./waiting";

/** Lines shown before "Show all". */
const SHOWN = 6;
/** A read that hangs may not hold the list back for ever. */
const WAIT_MS = 2_000;
const LINE = "flex min-h-11 w-full items-center gap-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring hover:bg-muted/60";

/**
 * What waits for this person, the oldest deadline first. Each line opens the exact thing, on its own page or right
 * here, and is gone when that is done. The list is drawn once its reads have answered, so no line jumps from under a finger.
 */
export function WaitingList({ waiting }: { waiting: Waiting }) {
  const { jobs, failed, pending, watched, notice } = waiting;
  const [patient, setPatient] = useState(true);
  const [drawn, setDrawn] = useState(false);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setPatient(false), WAIT_MS);
    return () => clearTimeout(id);
  }, []);
  const ready = drawn || !pending || !patient;
  // Once drawn it stays, whatever is read again.
  if (ready && !drawn) setDrawn(true);
  if (!watched) return null;
  const shown = all ? jobs : jobs.filter((job, index) => index < SHOWN || job.key === open);
  return (
    <section aria-label="Waiting for you" className="min-w-0">
      <h2 className="text-sm font-semibold">Waiting for you</h2>
      {notice ? <p role="status" className="py-1 text-sm">{notice}</p> : null}
      {!ready ? <Skeleton className="mt-1 h-11 w-full"><span className="sr-only">Loading</span></Skeleton> : (
        <>
          {jobs.length ? (
            <ul className="divide-y divide-border border-b border-border">
              {shown.map((job) => <Line key={job.key} job={job} open={open === job.key} onToggle={() => setOpen((current) => current === job.key ? null : job.key)} />)}
            </ul>
          ) : failed.length || pending ? null : <p className="py-2 text-sm text-muted-foreground">Nothing is waiting.</p>}
          {!all && jobs.length > shown.length ? <Button variant="ghost" className="min-h-11" onClick={() => setAll(true)}>Show all {jobs.length}</Button> : null}
        </>
      )}
      {failed.map(({ what, again }) => (
        <p key={what} className="flex flex-wrap items-center gap-x-2 text-sm">
          <span role="status">Could not check {what}.</span>
          <Button variant="ghost" className="min-h-11" aria-label={`Try again: ${what}`} onClick={again}>Try again</Button>
        </p>
      ))}
    </section>
  );
}

function Words({ job, icon }: { job: Job; icon: ReactNode }) {
  return (
    <>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className={cn("font-medium", job.urgent && "text-destructive")}>{job.text}</span>
        {job.note ? <span className="block text-xs text-muted-foreground">{job.note}</span> : null}
      </span>
      {icon}
    </>
  );
}

function Line({ job, open, onToggle }: { job: Job; open: boolean; onToggle: () => void }) {
  const Icon = open ? ChevronDown : ChevronRight;
  const icon = <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
  return (
    <li>
      {job.href !== undefined
        ? <Link href={job.href} className={LINE}><Words job={job} icon={icon} /></Link>
        : <button type="button" className={LINE} aria-expanded={open} onClick={onToggle}><Words job={job} icon={icon} /></button>}
      {open && job.detail ? <div className="pb-2">{job.detail()}</div> : null}
    </li>
  );
}
