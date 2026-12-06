import { api } from "convex/_generated/api";
import { readConvex as read } from "./convex-read";

export function getServiceCatalog(args: {
  category?: string;
  query?: string;
  cursor?: string;
  categoryAfter?: string;
}) {
  return Promise.all([
    read((client) =>
      client.query(api.services.publicServices.categories, {
        ...(args.categoryAfter ? { after: args.categoryAfter } : {}),
      }),
    ),
    read((client) =>
      client.query(api.services.publicServices.list, {
        ...(args.category ? { category: args.category } : {}),
        ...(args.query ? { query: args.query } : {}),
        paginationOpts: { numItems: 20, cursor: args.cursor ?? null },
      }),
    ),
  ]);
}

export function getPublicService(slug: string) {
  return read((client) => client.query(api.services.publicServices.getBySlug, { slug }));
}
