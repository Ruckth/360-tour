// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { useMyPermissions } from "@/components/admin/customer-visit/use-my-permissions";

it("the same switches are the same list each time they come in, and another once one changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const seen: (readonly CustomerPermission[])[] = [];
  function Page() { seen.push(useMyPermissions()); return null; }
  const root = createRoot(document.createElement("div"));
  const comesIn = async (customerPermissions: CustomerPermission[] | undefined) => {
    const access = { customerPermissions } as StaffAccessView;
    await act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(Page))));
    return seen.at(-1)!;
  };
  const first = await comesIn(["care", "money"]);
  expect(first).toEqual(["care", "money"]);
  expect(await comesIn(["care", "money"])).toBe(first);
  expect(await comesIn(["care"])).toEqual(["care"]);
  const none = await comesIn(undefined);
  expect(none).toEqual([]);
  expect(await comesIn([])).toBe(none);
  expect(await comesIn(["care", "money"])).toBe(first);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
