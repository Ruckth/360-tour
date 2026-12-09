// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Property } from "@/lib/data/properties";
import { openSelect } from "../support/select-field";
import { fakeTourClient } from "./tour-live-client";

const env = vi.hoisted(() => ({
  client: undefined as unknown,
  userId: null as string | null,
  /** The separate server read: resolve or reject it from a test. */
  reads: [] as { slug: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }[],
  /** The canvas once it shows a room scene (the real TourCanvas mounts its scene only for a selected source). */
  canvas: undefined as undefined | { inputLocked?: boolean; initialTextureConfirmed: boolean; onNavigate: (roomId: string) => void },
  /** The canvas surface, which mounts early and stays empty while the room list is unconfirmed. */
  surface: undefined as undefined | { rooms: { id: string }[]; currentRoomId: string },
  /** Panorama paths a scene would request; only a scene with a selected source requests one. */
  requested: [] as string[],
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query(_query: unknown, { slug }: { slug: string }) {
      return new Promise((resolve, reject) => env.reads.push({ slug, resolve, reject }));
    }
  },
}));
vi.mock("use-intl", () => ({
  useTranslations: () => (key: string, values?: { visited: number; total: number }) =>
    key === "roomsExplored" && values ? `${values.visited}/${values.total} rooms explored` : key,
}));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ userId: env.userId }) }));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useConvex: () => env.client,
}));
vi.mock("@/lib/i18n/use-public-messages", () => ({ usePublicMessages: () => ({ Rooms: {} }) }));
// Like the real TourCanvas, the surface mounts as soon as the viewer opens, and its scene only for the
// requested room's source. A scene reports that room as painted at once and finishes transitions immediately;
// an empty surface reports nothing.
vi.mock("@/components/tour/TourCanvas", async () => {
  const { useEffect } = await import("react");
  type Props = {
    rooms: { id: string; imagePath: string }[]; currentRoomId: string; transitioning: boolean; onLoaded: () => void;
    inputLocked?: boolean; initialTextureConfirmed: boolean; onStatusChange: (status: string, roomId: string) => void;
    onTransitionComplete: () => void; onNavigate: (roomId: string) => void;
  };
  function Scene(props: Props & { source: string }) {
    env.canvas = props;
    const { currentRoomId, source, transitioning, onLoaded, onStatusChange, onTransitionComplete } = props;
    useEffect(() => {
      env.requested.push(source);
      onLoaded();
      onStatusChange("ready", currentRoomId);
      if (transitioning) onTransitionComplete();
    }, [currentRoomId, source, transitioning, onLoaded, onStatusChange, onTransitionComplete]);
    return null;
  }
  return {
    TourCanvas(props: Props) {
      env.surface = props;
      const source = props.rooms.find((room) => room.id === props.currentRoomId)?.imagePath;
      return source ? createElement(Scene, { ...props, source }) : null;
    },
  };
});

const { TourViewer } = await import("@/components/tour/TourViewer");

const scene = (slug: string) => ({ slug, name: `Room ${slug}`, imagePath: `/tour/${slug}.webp`, hotspots: [] });
const scenes = (...slugs: string[]) => slugs.map(scene);
const villa = (id: string) => ({ id, name: `Villa ${id}`, tourRoomIds: [] }) as unknown as Property;

describe("live tour freshness and selection", () => {
  let root: Root;
  let convex: ReturnType<typeof fakeTourClient>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    convex = fakeTourClient();
    env.client = convex.client;
    env.userId = null;
    env.reads = [];
    env.canvas = undefined;
    env.surface = undefined;
    env.requested = [];
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    document.body.style.overflow = "";
    vi.unstubAllGlobals();
  });

  const render = (property = villa("a")) =>
    act(async () => root.render(createElement(TourViewer, { property, onClose: () => {} })));
  const deliver = (slug: string, value: unknown) => act(async () => convex.deliver(slug, value));
  const viewer = () => document.querySelector<HTMLElement>('[data-testid="tour-viewer"]');
  const shown = () => viewer()?.dataset.requestedRoom;
  const live = () => viewer()?.dataset.live;
  const button = (name: string) =>
    [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === name).at(-1);
  const click = (name: string) => act(async () => button(name)!.click());
  /** Before confirmation: an empty surface, no selected source or scene, no panorama request, input locked, intro up. */
  const expectUnconfirmed = () => {
    expect(env.surface).toMatchObject({ rooms: [], currentRoomId: "" });
    expect(env.canvas).toBeUndefined();
    expect(env.requested).toEqual([]);
    expect(viewer()?.getAttribute("aria-busy")).toBe("true");
    expect(document.body.textContent).toContain("loading");
  };
  const neighbors = () => [...document.querySelectorAll('button[aria-disabled]:not([role="combobox"])')]
    .map((b) => b.textContent?.trim()).filter((text) => text?.startsWith("Room "));

  it("opens exactly one subscription per open viewer and closes it on unmount", async () => {
    await render();
    await deliver("a", scenes("x", "y"));
    await render();
    expect(convex.subscribed).toEqual(["a"]);
    expect(convex.open()).toEqual(["a"]);
    await act(async () => root.unmount());
    expect(convex.open()).toEqual([]);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  it("chooses a scene inside the tour dialog and dismisses just the menu with Escape", async () => {
    const onClose = vi.fn();
    await act(async () => root.render(createElement(TourViewer, { property: villa("a"), onClose })));
    await deliver("a", scenes("x", "y"));
    const trigger = viewer()!.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    const rooms = await openSelect(trigger);
    expect(rooms.map(room => room.textContent)).toEqual(["Room x", "Room y"]);
    expect(viewer()!.contains(rooms[1])).toBe(true);
    await act(async () => rooms[1].click());
    expect(shown()).toBe("y");

    const reopened = await openSelect(trigger);
    await act(async () => {
      reopened[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts over for a different villa or identity without showing the previous scenes", async () => {
    await render(villa("a"));
    await deliver("a", scenes("x", "y"));
    await click("Room y");
    expect(shown()).toBe("y");

    await render(villa("b"));
    expect(convex.open()).toEqual(["b"]);
    expect(shown()).toBe("");
    await deliver("b", scenes("p", "q"));
    expect(shown()).toBe("p");

    env.userId = "user_signed_in";
    await render(villa("b"));
    expect(convex.subscribed).toEqual(["a", "b", "b"]);
    expect(convex.open()).toEqual(["b"]);
    // The value retained under the old identity is neither shown nor a confirmation.
    expect(shown()).toBe("");
    await deliver("b", scenes("p", "q"));
    expect(shown()).toBe("p");
    expect(live()).toBe("confirmed");
  });

  it("clears the view and input for a null result, and restores it when active again", async () => {
    await render();
    await deliver("a", scenes("x", "y"));
    expect(button("Room y")).toBeDefined();
    await deliver("a", null);
    expect(viewer()?.dataset.sceneStatus).toBe("empty");
    expect(neighbors()).toEqual([]);
    await deliver("a", scenes("x", "y"));
    expect(shown()).toBe("x");
  });

  it("follows the first scene after a reorder until the guest chooses one", async () => {
    await render();
    await deliver("a", scenes("x", "y", "z"));
    expect(shown()).toBe("x");
    await deliver("a", scenes("z", "x", "y"));
    expect(shown()).toBe("z");
  });

  it("keeps an explicit choice through a reorder and updates its neighbors", async () => {
    await render();
    await deliver("a", scenes("x", "y", "z"));
    await click("Room y");
    expect(shown()).toBe("y");
    expect(neighbors()).toEqual(["Room x", "Room z"]);
    await deliver("a", scenes("x", "z", "y"));
    expect(shown()).toBe("y");
    expect(neighbors()).toEqual(["Room z", "Room x"]);
  });

  it("counts only explored rooms still present in the live tour", async () => {
    await render();
    await deliver("a", scenes("x", "y"));
    await click("Room y");
    expect(viewer()?.textContent).toContain("2/2 rooms explored");

    await deliver("a", scenes("y"));
    expect(viewer()?.textContent).toContain("1/1 rooms explored");
    await deliver("a", scenes("y", "z"));
    expect(viewer()?.textContent).toContain("1/2 rooms explored");
    await click("Room z");
    expect(viewer()?.textContent).toContain("2/2 rooms explored");
  });

  it("falls back to the first scene when the chosen one is removed, even if it returns", async () => {
    await render();
    await deliver("a", scenes("x", "y", "z"));
    await click("Room y");
    await deliver("a", scenes("x", "z"));
    expect(shown()).toBe("x");
    await deliver("a", scenes("z", "y", "x"));
    expect(shown()).toBe("z");
  });

  it("locks navigation offline and after reconnect until the server delivers again", async () => {
    await render();
    await deliver("a", scenes("x", "y"));
    expect(live()).toBe("confirmed");
    expect(viewer()?.getAttribute("aria-busy")).toBe("false");

    await act(async () => convex.disconnect());
    expect(live()).toBe("unconfirmed");
    expect(viewer()?.getAttribute("aria-busy")).toBe("true");
    expect(button("Room y")?.getAttribute("aria-disabled")).toBe("true");
    await click("Room y");
    expect(shown()).toBe("x");

    // The retained value is identical to the server's, but has not been re-sent on this connection.
    await act(async () => convex.reconnect());
    expect(live()).toBe("unconfirmed");
    await click("Room y");
    expect(shown()).toBe("x");

    await deliver("a", scenes("x", "y"));
    expect(live()).toBe("confirmed");
    await click("Room y");
    expect(shown()).toBe("y");
  });

  it("never shows a retained value on its own while its archive is pending", async () => {
    convex.cache("a", scenes("x", "y"));
    await render();
    expect(shown()).toBe("");
    expectUnconfirmed();
    // The server already reports the villa archived: the retained scenes are not shown.
    await act(async () => env.reads[0].resolve(null));
    expect(shown()).toBe("");
    expectUnconfirmed();
    await deliver("a", null);
    expect(viewer()?.dataset.sceneStatus).toBe("empty");
  });

  it("confirms a value held by another watch with one server read when nothing changes", async () => {
    convex.cache("a", scenes("x", "y"));
    await render();
    expect(env.reads.map((read) => read.slug)).toEqual(["a"]);
    expect(convex.open()).toEqual(["a"]);
    await act(async () => env.reads[0].resolve(scenes("x", "y")));
    expect(shown()).toBe("x");
    expect(live()).toBe("confirmed");
  });

  it("waits for the live delivery when the server read fails", async () => {
    convex.cache("a", scenes("x", "y"));
    await render();
    await act(async () => env.reads[0].reject(new Error("offline")));
    expect(shown()).toBe("");
    await deliver("a", scenes("x", "y"));
    expect(shown()).toBe("x");
    expect(live()).toBe("confirmed");
  });

  it("asks the server only when the client already held a value", async () => {
    await render();
    await deliver("a", scenes("x"));
    expect(env.reads).toEqual([]);
  });

  it("locks drag and hotspot navigation while unconfirmed, keeping the scene frozen", async () => {
    await render();
    await deliver("a", scenes("x", "y"));
    expect(env.canvas?.inputLocked).toBe(false);
    expect(env.canvas?.initialTextureConfirmed).toBe(true);
    await act(async () => convex.disconnect());
    expect(shown()).toBe("x");
    expect(env.canvas?.inputLocked).toBe(true);
    expect(env.canvas?.initialTextureConfirmed).toBe(false);
    await act(async () => env.canvas!.onNavigate("y"));
    expect(shown()).toBe("x");
    await act(async () => convex.reconnect());
    expect(env.canvas?.inputLocked).toBe(true);
    expect(env.canvas?.initialTextureConfirmed).toBe(false);
    await deliver("a", scenes("x", "y"));
    expect(env.canvas?.inputLocked).toBe(false);
    expect(env.canvas?.initialTextureConfirmed).toBe(true);
    await act(async () => env.canvas!.onNavigate("y"));
    expect(shown()).toBe("y");
  });
  it("neither paints nor unlocks from a read that started before a reconnect", async () => {
    convex.cache("a", scenes("x", "y"));
    await render();
    await act(async () => convex.disconnect());
    // Archived meanwhile; the new connection's re-delivery is still on its way.
    await act(async () => convex.reconnect());
    await act(async () => env.reads[0].resolve(scenes("x", "y")));
    expect(shown()).toBe("");
    expectUnconfirmed();
    await deliver("a", null);
    expect(viewer()?.dataset.sceneStatus).toBe("empty");
  });

  it("shows nothing when mounted offline until the reconnect delivery", async () => {
    convex.cache("a", scenes("x", "y"));
    convex.disconnect();
    await render();
    expect(env.reads).toEqual([]);
    expect(shown()).toBe("");
    expectUnconfirmed();
    await act(async () => convex.reconnect());
    expect(shown()).toBe("");
    await deliver("a", scenes("x", "y"));
    expect(shown()).toBe("x");
    expect(live()).toBe("confirmed");
  });

  it("ignores the previous villa's read after a route change", async () => {
    convex.cache("a", scenes("x"));
    convex.cache("b", scenes("p"));
    await render(villa("a"));
    await render(villa("b"));
    expect(env.reads.map((read) => read.slug)).toEqual(["a", "b"]);
    await act(async () => env.reads[0].resolve(scenes("x")));
    expect(shown()).toBe("");
    await act(async () => env.reads[1].resolve(scenes("p")));
    expect(shown()).toBe("p");
  });
});
