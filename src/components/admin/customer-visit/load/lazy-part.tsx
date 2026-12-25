import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useUnsentCount } from "../files/unsent";
import { loadPart, offline, PartNotLoaded } from "./load-part";

/** What a part that didn't arrive can offer. `retried`: "Try again" has been used here already. */
export type PartFailure = { retry: () => void; retried: boolean };
type Ui<Props> = {
  /** While it is on its way. Without this, the nearest Suspense around it says so. */
  waiting?: (props: Props) => ReactNode;
  /** In its place when it didn't arrive. Without this: a line with "Try again", and "Close" if it has `onClose`. */
  failed?: (props: Props, failure: PartFailure) => ReactNode;
};
type PropsOf<Value> = Value extends ComponentType<infer Props> ? Props : never;
export type LazyPart<Props> = ComponentType<Props> & { preload: () => void };

/**
 * React's lazy(), except that a part that fails to load stays its own problem: the page around it goes on,
 * "Try again" really asks again, and only a load failure is caught here.
 */
export function lazyPart<Module, Name extends keyof Module = "default" & keyof Module>(
  load: () => Promise<Module>, name?: Name, ui: Ui<PropsOf<Module[Name]>> = {},
): LazyPart<PropsOf<Module[Name]>> {
  type Props = PropsOf<Module[Name]> & object;
  let ready: ComponentType<Props> | undefined;
  let coming: Promise<ComponentType<Props>> | undefined;
  let made: ComponentType<Props> | undefined;
  const fetch = () => coming ??= loadPart(load).then(
    (module) => ready = module[(name ?? "default") as Name] as ComponentType<Props>,
    (error: unknown) => { coming = undefined; throw error; },
  );
  const make = () => lazy(() => fetch().then((part) => ({ default: part }))) as unknown as ComponentType<Props>;
  // `made` is shared by every place that draws this part; it changes only through these three.
  const current = () => ready ?? (made ??= make());
  const renew = () => (made = make());
  const forget = (failed: ComponentType<Props>) => { if (made === failed) made = undefined; };

  function Part(props: Props) {
    // Kept for as long as this is on screen: swapping it would draw the part anew and lose what is typed in it.
    const [Shown, setShown] = useState(current);
    const [tries, setTries] = useState(0);
    const retry = () => { const next = renew(); setShown(() => next); setTries((n) => n + 1); };
    const shown = <Shown {...props} />;
    return (
      <Boundary key={tries} onFail={() => forget(Shown)}
        failed={() => ui.failed ? ui.failed(props, { retry, retried: tries > 0 }) : <LoadFailed retry={retry} retried={tries > 0} close={(props as { onClose?: () => void }).onClose} />}>
        {ui.waiting ? <Suspense fallback={ui.waiting(props)}>{shown}</Suspense> : shown}
      </Boundary>
    );
  }
  Part.preload = () => { if (!offline()) void fetch().catch(() => {}); };
  return Part as unknown as LazyPart<PropsOf<Module[Name]>>;
}

/** A reload is the last resort, and is never suggested while photos wait to be sent. */
export default function LoadFailed({ retry, retried, close }: PartFailure & { close?: () => void }) {
  const waiting = useUnsentCount();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm print:hidden">
      <span className="min-w-0 text-destructive">Couldn’t load this. Check your connection.</span>
      <Button type="button" variant="outline" className="min-h-11" onClick={retry}>Try again</Button>
      {retried && !waiting && !offline() ? <Button type="button" variant="outline" className="min-h-11" onClick={() => window.location.reload()}>Reload page</Button> : null}
      {close ? <Button type="button" variant="ghost" className="min-h-11" onClick={close}>Close</Button> : null}
      {retried && waiting ? <span className="min-w-0 basis-full">Keep this page open: photos are still waiting to upload.</span> : null}
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode; failed: () => ReactNode; onFail: () => void }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch() { this.props.onFail(); }
  render() {
    if (this.state.error === undefined) return this.props.children;
    // Anything else is a fault of the part itself, for whoever handled it before.
    if (!(this.state.error instanceof PartNotLoaded)) throw this.state.error;
    return this.props.failed();
  }
}
