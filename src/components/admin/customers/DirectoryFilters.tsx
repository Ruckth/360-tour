import { SlidersHorizontal } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useRouter } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import { CHASE_FILTERS, chasePath, FILTER_LABELS, type ChaseFilter } from "./customer-chase";
import { viewPath } from "./customer-ui";

const CHASE_OPTIONS = CHASE_FILTERS.map(value => ({ value, label: FILTER_LABELS[value] }));

/** The view sheet: every list in one place (the phone's way to switch), and To chase's reason. Sort is its own menu. */
export function DirectoryFilters({ views, currentView, chase }: {
  views: { value: string; label: string; href: AppHref }[];
  currentView: string;
  chase?: ChaseFilter;
}) {
  const router = useRouter();
  const viewGroup = useId();
  const chaseId = useId();
  const active = currentView !== "all";

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="icon" variant="outline" className="relative size-11" title="Customer filters" aria-label={active ? "Customer filters, active" : "Customer filters"}>
          <SlidersHorizontal aria-hidden className="size-5" />
          {active ? <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary ring-2 ring-background" /> : null}
        </Button>
      </DialogTrigger>
      <DialogContent className="md:max-w-sm" aria-describedby={undefined}>
        <DialogTitle>Customer filters</DialogTitle>
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="mb-2 text-sm font-medium">View</legend>
          {views.map(({ value, label, href }) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-muted has-checked:border-primary has-checked:bg-primary/5 has-checked:font-semibold has-focus-visible:ring-2 has-focus-visible:ring-ring">
              <input type="radio" name={viewGroup} value={value} checked={currentView === value} onChange={() => router.replace(href)} className="size-4 shrink-0 accent-primary" />
              {label}
            </label>
          ))}
        </fieldset>
        {chase ? (
          <div className="grid gap-2 text-sm font-medium">
            <label htmlFor={chaseId}>To chase filter</label>
            <SelectField id={chaseId} value={chase} options={CHASE_OPTIONS}
              onValueChange={chosen => router.replace(chasePath(CHASE_FILTERS.find(value => value === chosen)))} />
          </div>
        ) : null}
        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
          {active ? <Button variant="ghost" onClick={() => router.replace(viewPath("all"))}>Reset</Button> : null}
          <DialogClose asChild><Button>Done</Button></DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
