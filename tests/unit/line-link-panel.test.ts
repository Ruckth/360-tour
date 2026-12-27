// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LineLinkPanel } from "@/components/admin/LineLinkPanel";

const state = vi.hoisted(() => ({
  status: undefined as { linkedAt: number | null; ready: boolean } | undefined,
  create: vi.fn(),
  unlink: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => state.status,
  useMutation: (ref: FunctionReference<"mutation">) => getFunctionName(ref).endsWith(":create") ? state.create : state.unlink,
}));

let root: Root;
const render = () => act(async () => root.render(createElement(LineLinkPanel, { ownerType: "staff", ownerId: "staff1" })));
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
const click = (text: string) => act(async () => button(text)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.status = { linkedAt: null, ready: true };
  state.create.mockReset().mockResolvedValue({ url: "https://line.me/R/oaMessage/%40example/?LINK-ABCDEFGHJK", expiresAt: 1 });
  state.unlink.mockReset().mockResolvedValue(null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Link LINE", () => {
  it("shows loading, then the code as a QR and a link, then what is linked with Unlink", async () => {
    state.status = undefined;
    await render();
    expect(document.querySelector('[role="status"]')).not.toBeNull();

    state.status = { linkedAt: null, ready: true };
    await render();
    await click("Link LINE");
    expect(state.create).toHaveBeenCalledWith({ ownerType: "staff", ownerId: "staff1" });
    expect(document.querySelector('[data-slot="qr-code"]')).not.toBeNull();
    expect(document.querySelector("a")?.getAttribute("href")).toContain("line.me/R/oaMessage");

    state.status = { linkedAt: Date.parse("2026-12-20T10:00:00+07:00"), ready: true };
    await render();
    expect(document.querySelector('[data-slot="qr-code"]')).toBeNull();
    expect(document.body.textContent).toContain("LINE linked");

    await click("Unlink LINE");
    expect(state.unlink).toHaveBeenCalledWith({ ownerType: "staff", ownerId: "staff1" });
    state.status = { linkedAt: null, ready: true };
    await render();
    // The used code does not come back, and no button appears where Unlink was.
    expect(document.querySelector('[data-slot="qr-code"]')).toBeNull();
    expect(document.querySelector("button")).toBeNull();
    // Focus stays in the panel, on what says it is done.
    expect(document.activeElement?.textContent).toBe("LINE unlinked.");
  });

  it("says why a code could not be made", async () => {
    state.create.mockRejectedValue(new ConvexError({ code: "refused", message: "Add the resort’s LINE ID in Settings first." }));
    await render();
    await click("Link LINE");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Add the resort’s LINE ID in Settings first.");
  });

  it("offers no code while LINE sending is not set up", async () => {
    state.status = { linkedAt: null, ready: false };
    await render();
    expect(button("Link LINE")).toBeUndefined();
    expect(document.body.textContent).toContain("isn’t set up");
  });
});
