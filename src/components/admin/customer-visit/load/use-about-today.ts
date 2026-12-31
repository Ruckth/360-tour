import { useQuery, type OptionalRestArgsOrSkip } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import { useForToday } from "@/components/admin/customers/use-for-today";

type OfCustomer = { customerId: Id<"customers"> };

/**
 * A read of what holds for this customer today: the warnings in effect, the doctor's rules, the sessions they can
 * still use. The page stays on screen over midnight, when nothing in the database changes, so the resort day is in the
 * arguments and each new day asks again. Until that answer is there, the last one for this customer stays: a warning
 * must not go away because the network is slow. `askAhead` asks with the same arguments.
 */
export function useAboutToday<Query extends FunctionReference<"query">>(query: Query, args: (FunctionArgs<Query> & OfCustomer) | "skip"): FunctionReturnType<Query> | undefined {
  const answer = useQuery(query, ...[useForToday(args)] as unknown as OptionalRestArgsOrSkip<Query>);
  const customerId: Id<"customers"> | null = args === "skip" ? null : args.customerId;
  const [last, setLast] = useState<{ customerId: Id<"customers">; answer: FunctionReturnType<Query> }>();
  if (customerId && answer !== undefined && (last?.customerId !== customerId || last.answer !== answer)) setLast({ customerId, answer });
  return answer ?? (customerId && last?.customerId === customerId ? last.answer : undefined);
}
