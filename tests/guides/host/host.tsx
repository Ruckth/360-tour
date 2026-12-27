// The app's side of the guides: the real pages with their How to buttons, the guide list and a guide's own page, over
// sample data. The address picks the page, as in the app; `?off` is the switch, `?role=…` who is signed in.
import { ConvexProvider } from "convex/react";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider, type AbstractIntlMessages } from "use-intl";
import { getFunctionName } from "convex/server";
import { api } from "convex/_generated/api";
import { GUIDES } from "convex/shared/guides";
import en from "../../../messages/commerce/en.json";
import { AdminBranchProvider } from "../../../src/components/admin/branch/branch-context";
import { ConfirmProvider } from "../../../src/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "../../../src/components/admin/staff-access";
import { answer, createFakeConvex, write } from "../../../src/guides/engine/fake-convex";
import { SCENES } from "../../../src/guides/scenes";
import { sampleStaff as access } from "../../../src/guides/sample/resort";
import { openPath, usePathname } from "../../../src/guides/stage/nav-shim";
import "./host.css";

// As routes are in the app: no page carries another page's code.
const HowToList = lazy(() => import("../../../src/components/admin/how-to/HowToList").then((module) => ({ default: module.HowToList })));
const HowToPage = lazy(() => import("../../../src/components/admin/how-to/HowToPage").then((module) => ({ default: module.HowToPage })));

declare global { interface Window { used: unknown[] } }
window.used = [];
const search = new URLSearchParams(location.search), role = search.get("role") === "manager" ? "manager" : "owner";
document.documentElement.classList.toggle("dark", search.has("dark"));
openPath(location.pathname + location.search);

const own = createFakeConvex(
  [answer(api.settings.howTo.recent)(() => ({ opened: 14, finished: 11, helped: 9, notYet: 2, stuckAt: [0, 0, 2, 0, 0] })),
    answer(api.settings.howTo.missing)(() => [{ topic: "transfer stock between branches", times: 3, lastAt: 2 }, { topic: "set a holiday", times: 1, lastAt: 1 }])],
  [write(api.settings.howTo.used)((args) => { window.used.push(args); return null; })],
);
const guide = Object.values(GUIDES).find(({ page }) => page.href === location.pathname);
const scene = guide && (await SCENES[guide.scene]!.load())();

const HowToButton = lazy(() => import("../../../src/components/admin/how-to/HowTo").then((module) => ({ default: module.HowToButton })));

function Page() {
  const path = usePathname(), id = /^\/admin\/how-to\/(.+)$/.exec(path)?.[1];
  if (id) return <HowToPage key={id} id={id} />;
  if (path === "/admin/how-to") return <HowToList />;
  // No page has two guides yet: this is the button such a page shows.
  if (path === "/admin/two-guides") return <div><HowToButton guides={["stock.count", "stock.write_off"]} /></div>;
  return scene?.pages[path] ?? <p>Went to {path}</p>;
}
const may = access(role);
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en as unknown as AbstractIntlMessages}>
    <ConvexProvider client={scene ? withUse(scene.client) : own}>
      <ConfirmProvider>
        <StaffAccessProvider access={{ ...may, ...(search.has("off") ? {} : { howTo: true as const }) }}>
          <AdminBranchProvider><main className="flex min-h-dvh flex-col bg-background text-foreground"><h1 className="sr-only">Admin</h1><Suspense fallback={null}><Page /></Suspense></main></AdminBranchProvider>
        </StaffAccessProvider>
      </ConfirmProvider>
    </ConvexProvider>
  </IntlProvider>,
);

/** A page's sample data, which knows nothing of guides, plus where the app counts them. */
function withUse(client: typeof own): typeof own {
  const save: typeof own.mutation = (...args) => Reflect.apply((getFunctionName(args[0]) === "settings/howTo:used" ? own : client).mutation, null, args);
  return { ...client, mutation: save } as typeof own;
}
