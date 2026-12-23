// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TeachAnswerForm } from "@/components/admin/ask-ai/forms/TeachAnswerForm";
import en from "../../messages/commerce/en.json";

/* Ask AI "Teach an answer": the guest question an owner chose is never dropped without them saying so. */

const data = vi.hoisted(() => ({ latest: "q-old" }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => getFunctionName(ref) === getFunctionName(api.marketing.queries.catalog)
    ? [{ _id: "v1", name: "Pool Villa", status: "active" }]
    : { groups: [{ latest: { _id: data.latest, userQuestion: "Is the pool heated?" } }], truncated: false },
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  data.latest = "q-old";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("keeps the chosen question when another guest asks the same thing", async () => {
  const onChange = vi.fn();
  const initial = { title: "Pool", answer: "It is heated.", search_terms: "pool heated", question_id: "q-old" };
  const config = { locale: "en", timeZone: "Asia/Bangkok", messages: en } as unknown as ComponentProps<typeof IntlProvider>;
  const render = () => act(async () => root.render(createElement(IntlProvider, config, createElement(TeachAnswerForm, { initial, onChange, key: "form" }))));
  await render();
  expect(onChange).toHaveBeenLastCalledWith(initial);
  data.latest = "q-new";
  await render();
  expect(onChange).toHaveBeenLastCalledWith(initial);
});
