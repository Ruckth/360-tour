import type { Page } from "@playwright/test";

type WireMessage = {
  type: string;
  requestId?: number;
  queryId?: number;
  udfPath?: string;
  success?: boolean;
  modifications?: WireMessage[];
  transitionId?: string;
  chunk?: string;
  partNumber?: number;
  totalParts?: number;
};

type Call = { type: "query" | "mutation" | "action"; path?: string; requestId?: number; queryId?: number };
type Observation = (Call & { event: "request" | "response"; success?: boolean }) |
  { type: "auth" | "socket"; event: "request" | "error"; success?: false };

function decode(payload: string | Buffer): WireMessage | null {
  try {
    const value = JSON.parse(payload.toString()) as WireMessage | null;
    return typeof value?.type === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Observe the installed SDK's sync protocol without intercepting traffic or persisting any frame bodies. */
export function observeConvex(page: Page, backend: string, clock: () => number) {
  const events: Array<Observation & { socket: number; tMs: number }> = [];
  const host = new URL(backend).host;
  let socketCount = 0;

  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (url.host !== host || !/^\/api\/[^/]+\/sync$/.test(url.pathname)) return;
    const socketId = ++socketCount;
    const queries = new Map<number, Call>();
    const requests = new Map<number, Call>();
    let transition: { id: string; parts: string[] } | undefined;
    const record = (entry: Observation) => events.push({ socket: socketId, tMs: clock(), ...entry });

    socket.on("framesent", ({ payload }) => {
      const message = decode(payload);
      if (!message) return;
      const { type, requestId, udfPath, modifications } = message;
      if (type === "Authenticate") record({ type: "auth", event: "request" });
      if ((type === "Mutation" || type === "Action") && requestId !== undefined) {
        const call: Call = { type: type === "Mutation" ? "mutation" : "action", path: udfPath, requestId };
        requests.set(requestId, call);
        record({ ...call, event: "request" });
      }
      if (type === "ModifyQuerySet") {
        for (const change of modifications ?? []) {
          if (change.type !== "Add" || change.queryId === undefined) continue;
          const call: Call = { type: "query", path: change.udfPath, queryId: change.queryId };
          queries.set(change.queryId, call);
          record({ ...call, event: "request" });
        }
      }
    });

    function receive(message: WireMessage) {
      const { type, requestId, success, modifications } = message;
      if ((type === "MutationResponse" || type === "ActionResponse") && requestId !== undefined) {
        const call = requests.get(requestId) ?? { type: type === "MutationResponse" ? "mutation" : "action", requestId };
        record({ ...call, event: "response", success });
        requests.delete(requestId);
      }
      if (type === "AuthError" || type === "FatalError") {
        record({ type: type === "AuthError" ? "auth" : "socket", event: "error", success: false });
      }
      if (type === "Transition") {
        for (const change of modifications ?? []) {
          const { queryId } = change;
          if (queryId === undefined) continue;
          if (change.type === "QueryRemoved") queries.delete(queryId);
          if (change.type !== "QueryFailed" && change.type !== "QueryUpdated") continue;
          const call = queries.get(queryId) ?? { type: "query", queryId };
          record({ ...call, event: "response", success: change.type === "QueryUpdated" });
        }
      }
    }

    socket.on("framereceived", ({ payload }) => {
      const message = decode(payload);
      if (!message) return;
      if (message.type !== "TransitionChunk") {
        receive(message);
        return;
      }
      const { transitionId, chunk, partNumber, totalParts } = message;
      if (!transitionId || chunk === undefined) return;
      if (partNumber === 0) transition = { id: transitionId, parts: [] };
      if (transition?.id !== transitionId || transition.parts.length !== partNumber) {
        transition = undefined;
        return;
      }
      transition.parts.push(chunk);
      if (transition.parts.length === totalParts) {
        const assembled = decode(transition.parts.join(""));
        transition = undefined;
        if (assembled?.type === "Transition") receive(assembled);
      }
    });
  });
  return events;
}
