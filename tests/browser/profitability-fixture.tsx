import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ProfitabilityScreen } from "@/components/admin/profitability/ProfitabilityScreen";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * Marketing › Profitability's report filters, in a memory router (the screen reads router state).
 * Nothing answers the report view, so the report stays loading; the filters render as they do on
 * first load. Query parameters: theme=dark for the dark theme.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const root = createRootRoute({
  component: () => <div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6" data-fixture-ready=""><ProfitabilityScreen /></div>,
});
const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ["/admin/marketing/profitability"] }) });
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
