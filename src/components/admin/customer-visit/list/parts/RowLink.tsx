import { useConvex } from "convex/react";
import type { ComponentProps } from "react";
import Link from "@/platform/link";
import { askAhead } from "../../load/ask-ahead";
import { useMyPermissions } from "../../use-my-permissions";
import { rowHref, type Row } from "./rows";

/** A link to one visit of today, which asks for the customer as it is pressed: a finger lifts a moment later. */
export default function RowLink({ row, ...props }: Omit<ComponentProps<typeof Link>, "href" | "onPointerDown" | "onKeyDown"> & { row: Pick<Row, "visit" | "customerId" | "activityKey" | "unconfirmed"> }) {
  const client = useConvex();
  const permissions = useMyPermissions();
  // An unconfirmed stay opens its booking, not a customer.
  const ask = () => { if (!row.unconfirmed) askAhead(client, permissions, row); };
  return <Link {...props} href={rowHref(row)} onPointerDown={(event) => { if (event.button === 0) ask(); }} onKeyDown={(event) => { if (event.key === "Enter") ask(); }} />;
}
