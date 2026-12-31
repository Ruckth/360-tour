import * as React from "react"

const MOBILE_BREAKPOINT = 768

/** Known in the first frame of a page opened in the app, so it is never laid out (or asks for data) as the other size first. The server says no. */
export function useIsMobile(breakpoint = MOBILE_BREAKPOINT) {
  // In rem, as Tailwind writes its breakpoints, so both agree when the browser's font size isn't 16px.
  return useMediaQuery(`(width < ${breakpoint / 16}rem)`)
}

export function useMediaQuery(query: string) {
  const subscribe = React.useCallback((onChange: () => void) => {
    const mql = window.matchMedia(query)
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [query])
  return React.useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false)
}
