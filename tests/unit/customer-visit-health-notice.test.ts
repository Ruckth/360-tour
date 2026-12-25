// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VisitCardProps, VisitData } from "@/components/admin/customer-visit/types";

const server = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));
vi.mock("convex/react", () => ({
  useQuery: (query: unknown, args: unknown) => args === "skip" ? undefined : server.answers[getFunctionName(query as never)],
  useMutation: () => async () => null,
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => async () => false }));

import BloodTestCard from "@/components/admin/customer-visit/health/BloodTestCard";
import ConsentNotice from "@/components/admin/customer-visit/health/ConsentNotice";
import NumbersCard from "@/components/admin/customer-visit/health/NumbersCard";
import PlanCard from "@/components/admin/customer-visit/health/PlanCard";
import ScanCard from "@/components/admin/customer-visit/health/ScanCard";

const visit = { key: "a_1", today: true, hideEmpty: false, cards: [{ id: "nums" }], steps: [{ id: "questions", kind: "form", formKey: "healthq" }] } as unknown as VisitData;
const status = (more: { on?: boolean; consent?: unknown } = {}) => ({ on: true, firstName: "Somchai", consent: null, language: "th", ...more });
const rule = { id: "w1", revision: 1, rule: "hold", source: "manual", by: "Dr. Example", from: "2026-12-01", until: null };
const CARDS: ComponentType<VisitCardProps>[] = [NumbersCard, ScanCard, BloodTestCard, PlanCard];

let host: HTMLDivElement, root: Root;
const show = (Part: ComponentType<VisitCardProps>, permissions: VisitCardProps["permissions"], more: Partial<VisitCardProps> = {}) =>
  void act(() => root.render(createElement(Part, { visit, customerId: "customer-1" as never, permissions, ...more })));
const buttons = () => [...host.querySelectorAll("button")].map((item) => item.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.answers = { "visits/health:status": status(), "visits/health:standing": { reviewId: null, rules: [] } };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("asking for the health agreement", () => {
  it("is one notice with one button for who adds health results", () => {
    show(ConsentNotice, ["healthAdd", "healthSee"]);
    expect(host.textContent).toContain("Ask Somchai before keeping health records");
    expect(buttons()).toEqual(["Ask the customer"]);
  });

  it("has no button without healthAdd, and says nothing to anyone else", () => {
    show(ConsentNotice, ["healthSee"]);
    expect(host.textContent).toContain("Ask Somchai before keeping health records");
    expect(buttons()).toEqual([]);
    show(ConsentNotice, ["care", "treat", "forms"]);
    expect(host.textContent).toBe("");
  });

  it("is gone once agreed, while records are off, and on a visit with nothing about health", () => {
    server.answers["visits/health:status"] = status({ consent: { state: "agreed" } });
    show(ConsentNotice, ["healthAdd"]);
    expect(host.textContent).toBe("");
    server.answers["visits/health:status"] = status({ on: false });
    show(ConsentNotice, ["healthAdd"]);
    expect(host.textContent).toBe("");
    server.answers["visits/health:status"] = status();
    show(ConsentNotice, ["healthAdd"], { visit: { ...visit, cards: [], steps: [] } as unknown as VisitData });
    expect(host.textContent).toBe("");
  });

  it.each([["without agreement", status()], ["while records are off", status({ on: false, consent: { state: "agreed" } })]])("leaves no health card and no Add or Write button %s", (_, answer) => {
    server.answers["visits/health:status"] = answer;
    for (const Card of CARDS) {
      show(Card, ["healthAdd", "healthSee"]);
      expect(host.textContent).toBe("");
      expect(buttons()).toEqual([]);
    }
  });

  it("keeps the doctor's running rule on screen, with nothing to write", () => {
    server.answers["visits/health:status"] = status({ on: false });
    server.answers["visits/health:standing"] = { reviewId: null, rules: [rule] };
    show(PlanCard, ["healthAdd", "healthSee"]);
    expect(host.textContent).toContain("Ask the doctor before treatment");
    expect(buttons()).toEqual([]);
  });
});
