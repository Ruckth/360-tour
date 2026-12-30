import { getFunctionName, type FunctionReference } from "convex/server";

/**
 * A Convex client for tests that replace `convex/react`: it keeps what a screen asks beside its first question
 * (`useAskAlongside`) in `asked`, as [name, arguments], and never answers.
 */
export function askedAhead() {
  const asked: [name: string, args: unknown][] = [];
  const client = {
    watchQuery: (query: FunctionReference<"query">, args: unknown) => {
      asked.push([getFunctionName(query), args]);
      return { onUpdate: () => () => {}, localQueryResult: () => undefined };
    },
  };
  return { asked, client };
}
