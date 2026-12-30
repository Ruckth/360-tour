// The part of Convex's sync protocol the shell tests need: a real client over a stand-in server that answers by who is signed in.
const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
export const token = (person: string, seconds = 3600) => {
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "none" })}.${encode({ sub: person, iat: now, exp: now + seconds })}.x`;
};
/** What `myAccess` answers, by person. */
export const access: Record<string, unknown> = {};

type ClientMessage = { type: string; tokenType?: string; value?: string; baseVersion?: number; newVersion?: number; modifications?: { type: string; queryId: number; udfPath: string }[] };
/** A question that names who asks, and fails for nobody. */
export const WHO = "test:who";
/** One answer per message, in the order they arrived. */
export class StandInSocket {
  static OPEN = 1;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (message: { data: string }) => void;
  onclose?: (event: object) => void;
  private version = { querySet: 0, identity: 0, ts: btoa("\0".repeat(8)) };
  private person: string | null = null;
  private asked = new Map<number, string>();
  private answered = new Map<number, string>();
  private work = Promise.resolve();
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
  send(data: string) {
    this.work = this.work.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      this.handle(JSON.parse(data) as ClientMessage);
    });
  }
  private handle(message: ClientMessage) {
    const startVersion = { ...this.version };
    if (message.type === "Authenticate") {
      this.person = message.tokenType === "None" ? null : (JSON.parse(atob(message.value!.split(".")[1])) as { sub: string }).sub;
      this.version.identity = message.baseVersion! + 1;
    } else if (message.type === "ModifyQuerySet") {
      this.version.querySet = message.newVersion!;
      for (const change of message.modifications!) {
        if (change.type === "Add") this.asked.set(change.queryId, change.udfPath);
        else this.asked.delete(change.queryId);
      }
    } else return;
    const modifications = [...this.asked].flatMap<object>(([queryId, path]) => {
      const value = path === "auth/staffAccess:myAccess" ? access[this.person ?? "nobody"] ?? null : path === WHO ? this.person : null;
      const answer = path === WHO && !this.person ? "refused" : JSON.stringify(value);
      if (this.answered.get(queryId) === answer) return [];
      this.answered.set(queryId, answer);
      if (answer === "refused") return [{ type: "QueryFailed", queryId, errorMessage: "Not authenticated", logLines: [], journal: null }];
      return [{ type: "QueryUpdated", queryId, value, logLines: [], journal: null }];
    });
    this.version.ts = btoa("\x01" + "\0".repeat(7));
    this.onmessage?.({ data: JSON.stringify({ type: "Transition", startVersion, endVersion: { ...this.version }, modifications }) });
  }
  close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: "" }); }
}
