import { useState, type ComponentType } from "react";
import { Button } from "@/components/ui/button";
import type { VisitPanelProps } from "../types";
import BookNextPanel from "./BookNextPanel";

/** "Book again" on the record of a past visit: Book next with that visit's service, extras and therapist. */
const BookAgain: ComponentType<VisitPanelProps> = (props) => {
  const [open, setOpen] = useState(false);
  if (!props.customerId || !props.visit.appointmentId || !props.permissions.includes("book")) return null;
  return (
    <>
      <Button type="button" variant="ghost" className="min-h-11 -ml-4 justify-self-start" onClick={() => setOpen(true)}>Book again</Button>
      {open ? <BookNextPanel {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
};
export default BookAgain;
