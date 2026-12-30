// @vitest-environment happy-dom
// How soon Marketing › Profitability asks for its report, and what it shows on return.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marketingCapabilities } from "convex/shared/marketingAccess";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { MarketingAccessProvider } from "@/components/admin/marketing/MarketingAccess";
import { ProfitabilityScreen } from "@/components/admin/profitability/ProfitabilityScreen";
import { KeptQueriesProvider } from "@/shared/convex/kept-queries";

type Ref = Parameters<typeof getFunctionName>[0];
const mocked = vi.hoisted(() => ({
  search: "from=2026-11-01&to=2026-11-30", status: undefined as "ready" | "expired" | undefined,
  openView: vi.fn(), report: vi.fn(), router: { navigate: () => Promise.resolve(), history: { push: () => {} } },
}));
const client = vi.hoisted(() => ({ query: (_ref: unknown, args: unknown) => mocked.report(args) as Promise<unknown>, watchQuery: () => ({ onUpdate: () => () => {}, localQueryResult: () => undefined }) }));
vi.mock("convex/react", () => ({
  useConvex: () => client,
  useMutation: (ref: Ref) => getFunctionName(ref).endsWith(":openView") ? mocked.openView : () => Promise.resolve(null),
  useQuery: (ref: Ref, args: unknown) => args !== "skip" && getFunctionName(ref).endsWith(":sourceStatus") ? mocked.status : undefined,
}));
vi.mock("@tanstack/react-router", async (original) => ({ ...await original<object>(), useRouter: () => mocked.router, useRouterState: () => undefined }));
vi.mock("@/platform/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocked.search), useRouter: () => mocked.router }));
vi.mock("@/platform/link", () => ({ default: ({ children }: { children?: unknown }) => createElement("a", null, children as never) }));
vi.mock("@/components/admin/profitability/ProfitOverview", () => ({ Overview: ({ report }: { report: { name: string } }) => createElement("p", { id: "report" }, report.name) }));

const report = (name: string) => ({ name, asOf: Date.UTC(2026, 11, 1, 3), health: { ready: true, updating: 0, late: [], fixes: [] }, services: [], sources: [], missingMonths: [], unmappedMonths: [], excludedCurrency: 0, detail: null, summary: {}, breakdown: [], expenses: [] });
let root: Root;
const page = (open = true, email = "owner@example.com") => createElement(ConfirmProvider, null, createElement(KeptQueriesProvider, null, open
  ? createElement(MarketingAccessProvider, { value: { email, role: "admin", capabilities: marketingCapabilities("admin"), pendingInvitation: null } }, createElement(ProfitabilityScreen, { detailPage: false })) : null));
const render = (...args: Parameters<typeof page>) => act(async () => root.render(page(...args)));
/** What a person reads: a report put away stays mounted for a draft in it, hidden. */
const shown = () => { const node = document.getElementById("report"); return node && !node.closest(".hidden") ? node.textContent : null; };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(mocked, { status: undefined, search: "from=2026-11-01&to=2026-11-30" });
  mocked.openView.mockReset().mockResolvedValue("view-1");
  mocked.report.mockReset().mockResolvedValue(report("November"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("asks for the report as soon as the view has its id, without waiting to hear whether the view still stands", async () => {
  await render();
  expect(mocked.report.mock.calls.map(([args]) => (args as { viewId: string }).viewId)).toEqual(["view-1"]);
  expect(shown()).toBe("November");
  mocked.status = "ready";
  await render();
  expect(mocked.report).toHaveBeenCalledOnce();
});

it("still puts an expired view away under an open page", async () => {
  await render();
  mocked.openView.mockReturnValue(new Promise(() => {}));
  mocked.status = "expired";
  await render();
  expect(shown()).toBeNull();
  expect(document.body.textContent).toContain("The report view expired");
});

it("shows the last report on return while it is read again, for the same dates and the same person only", async () => {
  await render();
  await render(false);
  mocked.report.mockReturnValue(new Promise(() => {}));
  await render();
  expect(shown()).toBe("November");
  expect(document.body.textContent).toContain("1 Dec");
  await render(false);
  mocked.search = "from=2026-10-01&to=2026-10-31";
  await render();
  expect(shown()).toBeNull();
  await render(false);
  mocked.search = "from=2026-11-01&to=2026-11-30";
  await render(true, "finance@example.com");
  expect(shown()).toBeNull();
});

it("gives a kept report its own time, not that of the report read last", async () => {
  const at = (name: string, minute: number) => ({ ...report(name), asOf: Date.UTC(2026, 11, 1, 3, minute) });
  const stamp = () => [...document.querySelectorAll('[role="status"]')].map((node) => node.textContent).find((text) => /Updated|Refreshed/.test(text ?? ""));
  mocked.report.mockResolvedValue(at("All services", 5));
  await render();
  const own = stamp();
  expect(own).toContain("10:05");
  mocked.search += "&category=spa";
  mocked.report.mockResolvedValue(at("Spa only", 30));
  await render();
  expect(stamp()).toContain("10:30");
  mocked.search = "from=2026-11-01&to=2026-11-30";
  mocked.report.mockReturnValue(new Promise(() => {}));
  await render();
  expect(shown()).toBe("All services");
  expect(stamp()).toBe(own);
});
