import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "@/platform/link";
import type { AppHref } from "@/platform/href";
import { staffTime } from "@/shared/format/dates";
import { useNextVisit } from "../list/use-next-visit";
import type { VisitData } from "../types";
import { customerVisitPath } from "./visit-url";

/** Shown once nothing on this visit is left for this person. */
export default function NextCustomer({ visit }: { visit: VisitData }) {
  // The list's part answers this; while it can't, there is simply no button.
  const { data } = useNextVisit(visit.key);
  return (
    <section aria-label="Done for you" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <p className="text-sm font-medium">Nothing left for you on this visit.</p>
      {data ? (
        <Button asChild className="min-h-11 justify-self-start">
          <Link href={data.customerId ? customerVisitPath(data.customerId, { visit: data.visit }) : `/admin/customers/visit/${data.visit}` as AppHref}>
            {`Next: ${data.name}${data.start === null ? "" : `, ${staffTime(data.start)}`}`}<ArrowRight aria-hidden className="size-4" />
          </Link>
        </Button>
      ) : null}
    </section>
  );
}
