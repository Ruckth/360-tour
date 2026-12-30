import { Button } from "@/components/ui/button";

/** A colleague saved the same thing while this form was open. Nothing is replaced until staff choose. */
export function ConflictNotice({ children, onReload }: { children: string; onReload: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-48">{children}</p>
      <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={onReload}>
        Reload &amp; keep my edits
      </Button>
    </div>
  );
}
