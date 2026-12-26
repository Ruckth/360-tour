import { lazy, Suspense, type ComponentProps } from "react";

const Real = lazy(() => import("../../components/ui/calendar").then((module) => ({ default: module.Calendar })));
/** The app's own calendar, loaded when a date field opens: it is large, and few guides open one. */
export const Calendar = (props: ComponentProps<typeof Real>) => <Suspense fallback={<div className="h-72 w-64" />}><Real {...props} /></Suspense>;
