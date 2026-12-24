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

/** Null when the read failed; `service: null` when the service is missing or archived. */
export function readPublicService(slug: string) {
  return read(async (client) => ({ service: await client.query(api.services.publicServices.getBySlug, { slug }) }));
}

export async function getPublicService(slug: string) {
  return (await readPublicService(slug))?.service ?? null;
}
