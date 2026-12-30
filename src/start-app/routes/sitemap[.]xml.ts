import { createFileRoute } from "@tanstack/react-router";
import { api } from "convex/_generated/api";
import { sitemapEntries } from "@/lib/server/search-index";

export const Route = createFileRoute("/sitemap.xml")({
  server: { handlers: {
    GET: async () => {
      const [{ getStartVillaSlugs }, { readConvex }] = await Promise.all([import("../villas.server"), import("@/lib/server/convex-read")]);
      // A failed or slow Settings read leaves /faq out: it is listed only while it is public. A failed villa
      // read leaves out the dates and photos, never a page.
      const [slugs, profile, catalog] = await Promise.all([
        getStartVillaSlugs(), readConvex((client) => client.query(api.settings.settings.publicProfile, {})),
        readConvex((client) => client.query(api.catalog.publicProperties.list, {})),
      ]);
      const entries = sitemapEntries(slugs, { includeFaq: profile?.guestFaq === true, villas: catalog?.villas });
      const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const items = entries.map(({ url, changeFrequency, priority, lastModified, images = [] }) =>
        `<url><loc>${escape(url)}</loc>${lastModified ? `<lastmod>${lastModified}</lastmod>` : ""}<changefreq>${changeFrequency}</changefreq><priority>${priority}</priority>${
          images.map((image) => `<image:image><image:loc>${escape(image)}</image:loc></image:image>`).join("")}</url>`);
      const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">', ...items, "</urlset>"].join("\n");
      return new Response(xml, { headers: { "content-type": "application/xml", "cache-control": "public, s-maxage=60" } });
    },
  } },
});
