import path from "node:path";
import type { Infer } from "convex/values";
import type { grantRole } from "../../convex/auth/validators";

type Workflow = { id: string; checkpoints: readonly string[] };
type Persona = {
  id: string;
  role: Infer<typeof grantRole>;
  emailEnv: string;
  branch: string;
  workflows: readonly Workflow[];
};

export const cashierBookingCharge = {
  id: "cashier-booking-charge",
  checkpoints: ["checkout", "find-booking", "review-stay-charge", "review-cash", "paid-receipt"],
};
export const managerRefundApprove = {
  id: "manager-refund-approve",
  checkpoints: ["approvals-ready", "review-refund-request", "approve-refund", "refunded-receipt"],
};
export const ownerDayTotals = {
  id: "owner-day-totals",
  checkpoints: ["today-overview", "balance-due-total", "stay-balance"],
};

export const personas = [
  { id: "cashier", role: "cashier", emailEnv: "E2E_CASHIER_EMAIL", branch: "Koh Samui", workflows: [cashierBookingCharge] },
  { id: "manager", role: "manager", emailEnv: "E2E_MANAGER_EMAIL", branch: "Koh Samui", workflows: [managerRefundApprove] },
  { id: "owner", role: "owner", emailEnv: "E2E_OWNER_EMAIL", branch: "Koh Samui", workflows: [ownerDayTotals] },
] satisfies Persona[];

export type CaptureRun = { persona: string; workflow: string; repeat: number };

export function qaRunDirectory(id: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id)) throw new Error("Invalid QA_RUN_ID");
  return path.resolve("output", "qa", id);
}

/** Temporary directory outside the checkout for sessions and raw traces; removed when the run ends. */
export function privateDirectory() {
  const dir = process.env.QA_PRIVATE_DIR;
  if (!dir) throw new Error("Run persona QA through bun run qa:personas");
  return dir;
}

export function authStatePath(persona: string) {
  return path.join(privateDirectory(), "auth", `${persona}.json`);
}

export function captureRun(project: string, tags: readonly string[], repeat: number): CaptureRun {
  const persona = personas.find(({ id }) => id === project);
  const workflow = persona?.workflows.find(({ id }) => tags.includes(`@wf-${id}`));
  if (!persona || !workflow) throw new Error(`No registered workflow for ${project} ${tags.join(" ")}`);
  return { persona: persona.id, workflow: workflow.id, repeat };
}

export function captureDirectory(root: string, run: CaptureRun) {
  return path.join(root, "s1", run.persona, run.workflow, `r${run.repeat}`);
}

export function checkpointStem(name: string, index: number) {
  return `${String(index + 1).padStart(2, "0")}-${name}`;
}

/** Error category for published files; full messages only reach the (redacted) terminal output. */
export function errorKind(message: string) {
  if (/Recording unusable/.test(message)) return "recording";
  if (/Timeout|timed out/i.test(message)) return "timeout";
  if (/expect\(|toBe|toHave|toContain/.test(message)) return "assertion";
  return "error";
}
