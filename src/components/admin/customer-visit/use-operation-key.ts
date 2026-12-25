import { useRef } from "react";

/** One key per thing asked for: the same tap again lands once, changed content is a new write. The server refuses a key sent with other content. */
export function useOperationKey() {
  const last = useRef({ of: "", key: "" });
  return (what: unknown) => {
    const of = JSON.stringify(what);
    if (last.current.of !== of) last.current = { of, key: crypto.randomUUID() };
    return last.current.key;
  };
}
