import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import MakePaper from "@/components/admin/customer-visit/papers/MakePaper";
import PaperView from "@/components/admin/customer-visit/papers/PaperView";
import type { PaperViewProps } from "@/components/admin/customer-visit/types";
import { GuestReceipt } from "@/components/receipt/GuestReceipt";
import { PAPER_TITLES } from "@/components/receipt/paper-words";
import { Button } from "@/components/ui/button";
import { usePageSearchParams, useRouter } from "@/platform/navigation";

/*
 * Stands in for the Money tab until it is built: one customer's papers as a plain list that opens each in the
 * panel, the invoice form for an open bill, and a way to give back a part of the last paid bill. `id` is a customer
 * id or a first name of the fixture (tom); `guest` shows what the customer's link opens (?token=).
 */
export function PapersPage({ id }: { id: string }) {
  const search = usePageSearchParams();
  if (id === "guest") return <GuestReceipt token={search.get("token") ?? ""} />;
  const named = (window as unknown as { visitFixture: { customers: Record<string, string> } }).visitFixture.customers;
  return <Papers customerId={(named[id] ?? id) as Id<"customers">} />;
}

function Papers({ customerId }: { customerId: Id<"customers"> }) {
  const { operations } = useStaffAccess().capabilities;
  const list = useQuery(api.pos.taxDocuments.list, { customerId, limit: 50 });
  // The fixture has one open bill (tom's airport car).
  const open = useQuery(api.pos.orders.listOpenOrders, { paginationOpts: { numItems: 5, cursor: null } })?.page[0]?._id;
  const order = useQuery(api.pos.orders.getOrder, open ? { orderId: open } : "skip")?.order, bill = order?.customerId === customerId ? order : undefined;
  const [shown, setShown] = useState<PaperViewProps["paper"] | null>(null), [invoicing, setInvoicing] = useState(false);
  const paid = list?.papers.find((paper) => paper.kind === "receipt" && paper.source && "orderId" in paper.source)?.source;
  return (
    <div className="grid max-w-2xl gap-3 p-6">
      <h1 className="text-xl font-semibold">Papers</h1>
      {list?.papers.map((paper) => (
        <Button key={JSON.stringify(paper.ref)} variant="outline" className="justify-between" data-kind={paper.kind} data-status={paper.status} onClick={() => setShown(paper.ref)}>
          {PAPER_TITLES[paper.kind][0]} {paper.number}
        </Button>
      ))}
      {operations && paid && "orderId" in paid ? <><GiveBack orderId={paid.orderId} /><Nameless orderId={paid.orderId} /></> : null}
      {bill && !invoicing ? <Button onClick={() => setInvoicing(true)}>Make invoice</Button> : null}
      {bill && invoicing ? (
        <MakePaper customerId={customerId} task={{ kind: "invoice", source: { orderId: bill._id }, revision: bill.revision }} person={list?.papers[0]?.buyer}
          onDone={(paper) => { setInvoicing(false); setShown({ documentId: paper.documentId }); }} onCancel={() => setInvoicing(false)} />
      ) : null}
      {shown ? <PaperView customerId={customerId} paper={shown} onClose={() => setShown(null)} /> : null}
    </div>
  );
}

/** The seeded bills are visits, so money goes back the way the calendar does it. */
function GiveBack({ orderId }: { orderId: Id<"orders"> }) {
  const refund = useMutation(api.services.commands.refundAppointment.refundAppointment), order = useQuery(api.pos.orders.getOrder, { orderId });
  const appointmentId = order?.lines[0]?.appointmentId, details = useQuery(api.services.admin.getAppointmentFinancials, appointmentId ? { appointmentId } : "skip");
  return appointmentId && details ? (
    <Button variant="secondary" onClick={() => void refund({ appointmentId, expectedRevision: details.revision, orderId, amount: 50_000, currency: "THB", method: "cash", reason: "Cut short", idempotencyKey: crypto.randomUUID() })}>Give back ฿500</Button>
  ) : null;
}

/** Takes the payer's name off a paid bill, as "Correct payment" on its receipt does, and opens that receipt. */
function Nameless({ orderId }: { orderId: Id<"orders"> }) {
  const amend = useMutation(api.pos.commands.amendOrderPayment.amendOrderPayment), order = useQuery(api.pos.orders.getOrder, { orderId })?.order, router = useRouter();
  return order ? (
    <Button variant="secondary" data-order={orderId} onClick={() => void amend({ orderId, expectedCorrectionRevision: order.correctionRevision ?? 0, idempotencyKey: crypto.randomUUID(), reason: "Not this person", customer: { customerId: null, expectedCustomerRevision: undefined } }).then(() => router.push(`/admin/receipt/${orderId}`))}>Nobody paid by name</Button>
  ) : null;
}
