export type TicketStatus =
  | "pending"
  | "ready"
  | "in_progress"
  | "review"
  | "done"
  | "blocked"
  | "cancelled";

export const TICKET_STATUSES: readonly TicketStatus[] = [
  "pending",
  "ready",
  "in_progress",
  "review",
  "done",
  "blocked",
  "cancelled",
];

export type TicketPrefix = "feat" | "fix" | "chore" | "refactor" | "docs";

export const TICKET_ID_PATTERN = /^\/?(feat|fix|chore|refactor|docs)-[a-z0-9][a-z0-9-]*$/;

export interface Ticket {
  id: string;
  title: string;
  status: TicketStatus;
  deps: string[];
  scope: string[];
  acceptance: string[];
  parent: string | null;
  /** Max 1 per ticket; the anti-loop-pit valve (§3.4). */
  escalations: number;
  assignee: string | null;
  branch: string;
  commits: string[];
  notes: string[];
  /** Current open attempt while in_progress; null otherwise. */
  attemptId?: string | null;
  /** FIX ticket this blocked ticket waits on; cleared once consumed. */
  escalationFix?: string | null;
  /** Failed attempt count, drives the poison-pill guard (§8.2). */
  failures?: number;
  /** Optional hints used to prefer a slot with matching skills (§4.2). */
  skills?: string[];
  /** Importance signal: ready tickets with higher weight are claimed first; defaults to 0. */
  weight?: number;
}

export type AttemptStatus = "open" | "revoked" | "done" | "failed";

export interface Attempt {
  attempt_id: string;
  ticket: string;
  slot: string;
  startedAt: string;
  status: AttemptStatus;
  endedAt?: string;
  finding?: string;
}

export interface TeamSlot {
  slot: string;
  /** Concrete provider+model, mandatory (§14.4). */
  provider: string;
  model: string;
  scope: string[];
  skills: string[];
  persona?: string;
}

export type BoardPostKind = "finding" | "proposal" | "question" | "decision" | "pm" | "human";

export interface BoardPost {
  ts: string;
  slot: string;
  kind: BoardPostKind;
  text: string;
  refs: string[];
}

export interface ExecutorResult {
  ok: boolean;
  commits: string[];
  finding?: string;
}

export interface ExecutorContext {
  signal?: AbortSignal;
  stateDir: string;
  acceptanceCmdTimeoutSec: number;
}

export class AgencyError extends Error {}

export class InvalidTransitionError extends AgencyError {}

export class ClaimRejectedError extends AgencyError {}

export class StaleAttemptError extends AgencyError {}

export class EscalationCapError extends AgencyError {}

export class GuardTrippedError extends AgencyError {}
