import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { PAPER_TITLES } from "@/components/receipt/paper-words";
import { Button } from "@/components/ui/button";
import PaperView from "./PaperView";
import type { PaperRef } from "./SendPaper";

/**
 * Under a bill's receipt: its papers that belong to nobody, because no customer was named. They are on no customer's
 * Money tab, so this is where they are found. Only for people who may open every customer and see money.
 */
export default function BillPapers({ orderId }: { orderId: Id<"orders"> }) {
  const on = useStaffAccess().customerSwitches?.visit === true;
  const permissions = useQuery(api.visits.access.mine, on ? {} : "skip")?.permissions ?? [];
  const may = permissions.includes("openAll") && permissions.includes("money");
  const papers = useQuery(api.pos.taxDocuments.list, may ? { customerId: null, source: { orderId }, limit: 30 } : "skip")?.papers;
  const [shown, setShown] = useState<PaperRef | null>(null);
  if (!papers?.length) return null;
  return (
    <section aria-label="Papers without a customer" className="mx-auto grid w-full max-w-6xl gap-2 px-4 pb-6 sm:px-6 print:hidden">
      <h2 className="text-base font-semibold">Papers without a customer</h2>
      <p className="text-sm text-muted-foreground">Nobody was named on this sale, so these are on no customer’s page.</p>
      <div className="flex flex-wrap gap-2">
        {papers.map((paper) => (
          <Button key={JSON.stringify(paper.ref)} type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal text-left" onClick={() => setShown(paper.ref)}>
            {PAPER_TITLES[paper.kind][0]} {paper.number}{paper.status === "issued" ? null : <span className="text-muted-foreground">{paper.status}</span>}
          </Button>
        ))}
      </div>
      {shown ? <PaperView customerId={null} paper={shown} onClose={() => setShown(null)} /> : null}
    </section>
  );
}
