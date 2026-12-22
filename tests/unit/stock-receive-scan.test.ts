// @vitest-environment happy-dom
/*
 * Scans on the receive sheet that come faster than the server answers: each is looked up in turn, none is lost, the
 * cursor goes to the last item, and the item found is said aloud.
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import { useReceiveScan } from "@/components/stock/scan/use-receive-scan";

const server = vi.hoisted(() => ({ calls: [] as { name: string; args: Record<string, unknown>; answer: (value: unknown) => void }[] }));
vi.mock("convex/react", () => {
  const convex = {
    query: (ref: FunctionReference<"query">, args: Record<string, unknown>) =>
      new Promise((answer) => { server.calls.push({ name: getFunctionName(ref), args, answer }); }),
  };
  return { useConvex: () => convex, useQuery: () => undefined, useMutation: () => async () => null };
});

let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.calls.length = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const intl = { locale: "en", messages: commerce, children: null };
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(Sheet))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function Sheet() {
  const [lines, setLines] = useState<string[]>([]);
  const scan = useReceiveScan({
    branchId: "branch" as never, mode: "direct", selectedOrderId: null, orderDetail: undefined, fixedOrder: false,
    allowDirectReceipt: true, lineIds: lines as never, saving: false, mark: () => () => {},
    switchToOrder: () => {}, receiveWithoutOrder: () => {},
    addLine: (row) => setLines((current) => [...current, row.variantId]),
  });
  return createElement("form", null, scan.marker, scan.field,
    ...lines.map((id) => createElement("input", { key: id, id: `direct-line-qty-${id}`, defaultValue: "" })));
}

/** Enter in the sheet's find box, which looks the code up as a scan does. */
async function find(code: string) {
  const box = document.querySelector<HTMLInputElement>("[data-scan-find] input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, code);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
}

/** Answers everything the server has been asked, and what that leads it to be asked. */
async function answerAll(items: Record<string, string>) {
  for (let next = 0; next < server.calls.length; next += 1) {
    const call = server.calls[next];
    await act(async () => {
      if (call.name === "commerce/stockScan:find") {
        const id = items[call.args.code as string];
        call.answer(id ? [{ variantId: id, productName: id, label: "Each" }] : []);
      } else {
        const [variantId] = call.args.variantIds as string[];
        call.answer([{ variantId, productName: variantId, label: "Each", sku: variantId, onHand: 0, onOrder: 0 }]);
      }
    });
    await act(async () => new Promise((done) => setTimeout(done, 5)));
  }
}

const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[id^="direct-line-qty-"]')].map((box) => box.id);
const note = () => document.querySelector('[data-testid="receive-scan-note"]')?.textContent ?? "";

describe("scans faster than the server", () => {
  it("adds both items, goes to the last and says which it is", async () => {
    await find("111111");
    await find("222222");
    await answerAll({ "111111": "soap", "222222": "towel" });
    expect(boxes()).toEqual(["direct-line-qty-soap", "direct-line-qty-towel"]);
    expect(document.activeElement?.id).toBe("direct-line-qty-towel");
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("Found towel · Each.");
  });

  it("keeps saying that an earlier code was not found", async () => {
    await find("999999");
    await find("222222");
    await answerAll({ "222222": "towel" });
    expect(boxes()).toEqual(["direct-line-qty-towel"]);
    expect(note()).toContain("999999");
    // The next scan on its own starts clean.
    await find("111111");
    await answerAll({ "222222": "towel", "111111": "soap" });
    expect(note()).toBe("");
  });
});
