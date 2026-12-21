import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { AffiliatesScreen } from "@/components/admin/marketing/AffiliatesScreen";
import { registerAffiliatesBackend } from "./marketing-affiliates-data";
import { enableLiveNavigation } from "./navigation-mock";

/*
 * The whole Affiliates screen (tabs, header, sheets) on fixture data, opened straight on one state:
 *   scenario=review-badge     Review with the count badge on its tab and six referrals to decide
 *   scenario=review-bulk      two "Busy device" rows ticked, the bulk bar over the list naming who they credit
 *   scenario=review-undo      those two allowed together: the Toast with Undo, the badge down to 4
 *   scenario=overview-search  Overview's partner search with "van" typed: one partner of six
 *   scenario=invite           the Invite partner sheet with a name typed and "Active now" on
 *   scenario=payouts          November's payout run, each partner linking to its own statement
 * When the page has reached its state, body[data-scenario-ready] is set.
 */
const STEPS: Record<string, { tab?: string; drive?: () => Promise<void> }> = {
  "review-badge": { tab: "review" },
  "review-bulk": { tab: "review", drive: tickTwo },
  "review-undo": {
    tab: "review",
    drive: async () => {
      await tickTwo();
      (await find(() => button("Different guests"))).click();
      (await find(() => button("Allow 2 credits"))).click();
      await find(() => button("Undo"));
    },
  },
  "overview-search": {
    drive: async () => type(await find(() => document.querySelector<HTMLInputElement>('input[aria-label="Find a partner"]')), "van"),
  },
  invite: {
    drive: async () => {
      (await find(() => button("Invite partner"))).click();
      await type(await find(() => document.querySelector<HTMLInputElement>("#invite-name")), "Khun Prasert Airport Transfer");
    },
  },
  payouts: { tab: "payouts" },
};

async function tickTwo() {
  for (const ref of ["BK-24117", "BK-24121"]) (await find(() => document.querySelector<HTMLInputElement>(`input[aria-label="Select ${ref}"]`))).click();
  await find(() => document.querySelector('[data-testid="review-bulk-bar"]'));
}
const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text && !item.disabled);
async function find<T>(lookup: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const found = lookup();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Fixture step did not find its element");
}
async function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

export async function renderScenario(scenario: string) {
  const step = STEPS[scenario];
  if (!step) throw new Error(`Unknown affiliates scenario ${scenario}`);
  registerAffiliatesBackend();
  // Tabs switch through the fixture router, as the screen's own tab strip does.
  enableLiveNavigation();
  const router = (window as unknown as { fixtureRouter: { replace: (href: string) => Promise<void> } }).fixtureRouter;
  if (step.tab) await router.replace(`/admin/marketing/affiliates?tab=${step.tab}`);
  createRoot(document.getElementById("root")!).render(
    <ConfirmProvider>
      <main className="min-h-dvh bg-background text-foreground">
        <h1 className="sr-only">Marketing</h1>
        <AffiliatesScreen />
      </main>
    </ConfirmProvider>,
  );
  await step.drive?.();
  document.body.dataset.scenarioReady = scenario;
}
