import { lazy, Suspense, type ComponentProps } from "react";
import type { CustomerDisplayControl as Display } from "../../components/admin/CustomerDisplayDialog";

const Real = lazy(() => import("../../components/admin/CustomerDisplayDialog").then((module) => ({ default: module.CustomerDisplayControl })));
/** The guest's own screen, set up from Checkout: the app's own a moment after the first screen, as it carries the QR drawing. */
export const CustomerDisplayControl = (props: ComponentProps<typeof Display>) => <Suspense fallback={null}><Real {...props} /></Suspense>;
/** Only for a cashier who has nothing but the till; the sample person is a manager or the owner. */
export const CashierAccountMenu = () => null;
