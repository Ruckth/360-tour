import { ArrowLeft } from "lucide-react";
import { useEffect } from "react";
import { PageLink } from "@/components/admin/customers/PageLink";
import { Button } from "@/components/ui/button";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { customerVisitPath } from "../../page/visit-url";
import { clearReturn, savedReturn } from "./return-link";

/** On Checkout and on a receipt, when a customer's visit page opened this bill: the way back to that visit. */
export default function ReturnToCustomer({ orderId }: { orderId: string | null }) {
  const router = useRouter();
  const saved = savedReturn();
  // Another bill, a new sale, or leaving Checkout: from then on it is Checkout as it always is.
  useEffect(() => {
    if (savedReturn()?.orderId !== orderId) clearReturn();
  }, [orderId]);
  useEffect(() => () => {
    if (savedReturn() && !/^\/admin\/(checkout|receipt)(\/|$)/.test(router.latestLocation().pathname)) clearReturn();
  }, [router]);
  if (!saved || saved.orderId !== orderId) return null;
  return (
    <PageLink target={{ customerId: saved.customerId }} off={null}>
      {(_href, customerId, name) => (
        <div className="mx-auto w-full max-w-6xl px-4 pt-3 sm:px-6 print:hidden">
          <Button asChild variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal">
            <Link href={customerVisitPath(customerId!, { visit: saved.visit, tab: saved.tab })} onClick={clearReturn}>
              <ArrowLeft aria-hidden className="size-4" />Back to {name}
            </Link>
          </Button>
        </div>
      )}
    </PageLink>
  );
}
