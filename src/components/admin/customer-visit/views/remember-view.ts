import { useState } from "react";
import { firstView } from "./compare-rules";

/** The kind of view only is kept, per card, for this device: never a value, a name or a customer. */
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, view: string) => { try { localStorage.setItem(key, view); } catch { /* private window: not remembered */ } };

export function useRememberedView<T extends string>(card: string, views: readonly T[], setting: string | undefined): [T, (view: T) => void] {
  const key = `visit-view:${card}`;
  const [picked, setPicked] = useState<{ key: string; view: T }>();
  const view = picked?.key === key && views.includes(picked.view) ? picked.view : firstView(views, read(key), setting);
  return [view, (next) => { write(key, next); setPicked({ key, view: next }); }];
}
