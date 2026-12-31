import { useCallback, useState } from "react";
import { useAddress } from "./address-state";

/**
 * One choice of a page's view (a tab, a filter, a week), kept in its address and left out while it is the
 * default. It follows the address on Back and links. `valid` refuses what a typed address may say.
 */
export function useViewInAddress<Value extends string>(name: string, fallback: Value, valid: (value: string) => boolean) {
  const { params, write } = useAddress();
  const read = params.get(name);
  const inAddress = read !== null && valid(read) ? (read as Value) : fallback;
  const [state, setState] = useState(() => ({ seen: inAddress, value: inAddress, sent: [] as Value[] }));
  if (state.seen !== inAddress) {
    // The address may still be catching up with typing: a value this page sent never replaces a newer one.
    const at = state.sent.indexOf(inAddress);
    setState(at < 0 ? { seen: inAddress, value: inAddress, sent: [] } : { ...state, seen: inAddress, sent: state.sent.slice(at + 1) });
  }
  const set = useCallback((value: Value) => {
    setState((now) => ({ ...now, value, sent: [...now.sent, value] }));
    write({ [name]: value === fallback ? null : value });
  }, [name, fallback, write]);
  return [state.value, set] as const;
}
