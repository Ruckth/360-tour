/** The number every paged list shares (shared-pages.ts). */
export const SHARED_PAGES = 0;

/** What `usePaginatedQuery` asks first for these arguments. */
export const firstPage = <Args extends object>(args: Args, numItems: number) => ({ ...args, paginationOpts: { numItems, cursor: null, id: SHARED_PAGES } });
