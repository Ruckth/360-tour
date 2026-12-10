import type { ComponentPropsWithRef } from "react";
import type { Href } from "../../src/platform/href";
import ProductionLink from "../../src/platform/link";

declare global {
  interface Window { __fixtureProductionLinks?: boolean }
}

// Outside a router a link is an ordinary anchor: clicking performs a real document
// navigation, which specs observe through the page URL (as the Next Link did here).
// A fixture that sets `window.__fixtureProductionLinks` gets the production link instead, which
// intercepts clicks and calls the fixture router (recorded, never performed).
export default function Link({ href, ...props }: Omit<ComponentPropsWithRef<"a">, "href"> & { href: Href }) {
  if (window.__fixtureProductionLinks) return <ProductionLink {...props} href={href} />;
  return <a {...props} href={href} />;
}
