import { createRoot } from "react-dom/client";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * Marketing's section links over a page, as the marketing layout route renders them.
 *   path=/admin/marketing/<page>   the current section (Dashboard … Affiliates)
 *   theme=dark                     dark app theme (light otherwise)
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");

createRoot(document.getElementById("root")!).render(
  <main className="min-h-dvh bg-background text-foreground">
    <h1 className="sr-only">Marketing</h1>
    <MarketingSectionNav>
      <section aria-label="Section content" className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <p className="text-sm text-muted-foreground">The section page sits here.</p>
      </section>
    </MarketingSectionNav>
  </main>,
);
