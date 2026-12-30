import { Button } from "@/components/ui/button";

/** What a colleague saved and what this form holds, in words. */
export type Difference = { label: string; theirs: string; mine: string };

/** A colleague saved the same thing while this form was open. Nothing is replaced until staff choose. */
export function ConflictNotice({ children, onReload, differences, onTakeTheirs }: {
  children: string;
  onReload: () => void;
  differences?: Difference[];
  onTakeTheirs?: () => void;
}) {
  return (
    <div role="alert" data-clash="" className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1 basis-48">
        <p>{children}</p>
        {differences?.length ? (
          <dl className="mt-1 grid gap-1">
            {differences.map(({ label, theirs, mine }) => (
              <div key={label} className="[overflow-wrap:anywhere]">
                <dt className="font-medium">{label}</dt>
                <dd>Theirs: <span className="whitespace-pre-wrap">{theirs || "nothing"}</span></dd>
                <dd>Yours: <span className="whitespace-pre-wrap">{mine || "nothing"}</span></dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {onTakeTheirs ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={onTakeTheirs}>Use theirs</Button> : null}
        <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={onReload}>
          Reload &amp; keep my edits
        </Button>
      </div>
    </div>
  );
}

/** After a refused save, brings the choice into view. */
export const showClash = () => requestAnimationFrame(() => document.querySelector("[data-clash]")?.scrollIntoView({ block: "nearest" }));
