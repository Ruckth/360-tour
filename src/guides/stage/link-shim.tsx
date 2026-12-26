import type { ComponentPropsWithRef } from "react";
import { openPath } from "./nav-shim";

/** The app's Link inside the frame: it opens the scene's own page. */
export default function Link({ href, preload, onClick, ...props }: Omit<ComponentPropsWithRef<"a">, "href"> & { href: string; preload?: boolean }) {
  void preload;
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        openPath(href);
      }}
    />
  );
}
