import { createRoot } from "react-dom/client";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import { registerFixtureFunctions } from "./convex-mock";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * Marketing's section links over a page, as the marketing layout route renders them.
 *   path=/admin/marketing/<page>   the current section (Dashboard … Affiliates)
 *   theme=dark                     dark app theme (light otherwise)
 *   scenario=badge                 7 referrals wait for a decision: Affiliates carries the count and opens Review
 *   scenario=badge-many            over 99 wait: the count reads 99+
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const WAITING: Record<string, number> = { badge: 7, "badge-many": 120 };
const waiting = WAITING[params.get("scenario") ?? ""];
if (waiting) registerFixtureFunctions({ queries: { "marketing/affiliateOverview:needsDecision": () => ({ count: Math.min(waiting, 99), more: waiting > 99 }) } });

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
