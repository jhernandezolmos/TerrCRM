/** Agent / MCP proposals: human-only approval, field snapshots, conflict detection (HANDOVER-aws §15.1). */
export type ProposalStatus = "pending" | "approved" | "rejected" | "executed" | "failed" | "conflict" | "expired";

export interface Proposal {
  id: string;
  tenantId: string;
  principalId: string;
  onBehalfOfUserId: string | null;
  command: string;
  targetObject: string;
  targetId: string | null;
  arguments: Record<string, unknown>;
  snapshot: Record<string, unknown>;
  summary: string;
  status: ProposalStatus;
  expiresAt: Date;
}

const TERMINAL: readonly ProposalStatus[] = ["rejected", "executed", "failed", "conflict", "expired"];

export function isTerminal(status: ProposalStatus): boolean {
  return TERMINAL.includes(status);
}

/** Fields whose current value differs from the snapshot taken when the proposal was made. */
export function detectConflict(snapshot: Record<string, unknown>, current: Record<string, unknown>): string[] {
  return Object.keys(snapshot).filter((k) => !deepEqual(snapshot[k], current[k]));
}

/** Approvers may edit ONLY the proposed fields. Returns the offending keys (empty = ok). */
export function illegalEdits(proposed: Record<string, unknown>, edits: Record<string, unknown>): string[] {
  return Object.keys(edits).filter((k) => !Object.hasOwn(proposed, k));
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
