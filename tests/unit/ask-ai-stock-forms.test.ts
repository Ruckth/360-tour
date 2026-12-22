// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ComponentProps, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";

/* The three stock task forms: the request each reports, and nothing without the stock role its task needs. */

const mocks = vi.hoisted(() => ({ roles: { requester: true, lead: true } as Record<string, boolean> }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "commerce/stock:access") return mocks.roles;
    if (name === "commerce/stock:selectedBalances") return [{ productName: "Linen robe", label: "Standard", onHand: 4 }];
    return [];
  },
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({
    current: { id: "branch_1", name: "Beach spa", state: "active" },
    branches: [{ id: "branch_1", name: "Beach spa", state: "active" }, { id: "branch_2", name: "Hill spa", state: "active" }],
  }),
}));

import { DraftTransferForm, RequestStockForm, SetReorderPointForm } from "@/components/admin/ask-ai/forms/StockTaskForms";
import type { TaskFormProps } from "@/components/admin/ask-ai/forms/task-forms";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.roles = { requester: true, lead: true };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const words = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;

async function show(Form: ComponentType<TaskFormProps>, initial: unknown) {
  const onChange = vi.fn();
  await act(async () => root.render(createElement(IntlProvider, words, createElement(Form, { initial, onChange }))));
  return () => onChange.mock.lastCall?.[0] as unknown;
}
const item = { variant_id: "variant_1" };

describe("Ask AI stock forms", () => {
  it.each([
    ["request stock", RequestStockForm, { quantity: 6, need_by: "2027-01-05", note: "Weekend" }],
    ["set a reorder point", SetReorderPointForm, { quantity: 0 }],
    ["draft a transfer", DraftTransferForm, { quantity: 2, destination_id: "branch_2" }],
  ] as const)("reports the request to %s at the working branch", async (_, Form, fields) => {
    const request = await show(Form, { ...item, ...fields });
    expect(request()).toEqual({ branch_id: "branch_1", ...item, ...fields });
    expect(host.textContent).toContain("Linen robe · Standard · 4 on hand");
  });

  it("reports nothing until an item and a whole number are in", async () => {
    expect((await show(RequestStockForm, {}))()).toBeNull();
    expect((await show(SetReorderPointForm, { ...item }))()).toBeNull();
  });

  it.each([
    [RequestStockForm, "You need the stock requester role at this branch."],
    [SetReorderPointForm, "You need the stock lead role at this branch."],
    [DraftTransferForm, "You need the stock requester role at this branch."],
  ] as const)("says which role is missing and reports nothing", async (Form, words) => {
    mocks.roles = { requester: false, lead: false };
    const request = await show(Form, { ...item, quantity: 2, destination_id: "branch_2" });
    expect(request()).toBeNull();
    expect(host.textContent).toContain(words);
  });
});
