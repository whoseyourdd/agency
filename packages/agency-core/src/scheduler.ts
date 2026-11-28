import { randomUUID } from "node:crypto";
import {
  escalationBudgetExceeded,
  openAttemptsExceeded,
  resolveGuards,
  type GuardConfig,
} from "./guards.js";
import { branchFor, TicketStore } from "./store.js";
import {
  AgencyError,
  ClaimRejectedError,
  EscalationCapError,
  GuardTrippedError,
  StaleAttemptError,
  type Attempt,
  type ExecutorResult,
  type TeamSlot,
  type Ticket,
} from "./types.js";

function normalizePath(value: string): string {
  const trimmed = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return trimmed === "." || trimmed === "**" || trimmed === "*" ? "" : trimmed;
}

function staticPrefix(glob: string): string {
  const wildcard = glob.search(/[*?[\]{]/);
  return normalizePath(wildcard === -1 ? glob : glob.slice(0, wildcard));
}

/**
 * Coarse glob intersection: compare the static prefixes.
 * shortcut: prefix containment can report a false overlap for wildcards inside a
 * segment; that only reduces parallelism. Upgrade to minimatch if scopes grow.
 */
export function globsIntersect(a: string, b: string): boolean {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  if (pa === "" || pb === "") return true;
  return pa === pb || pa.startsWith(pb) || pb.startsWith(pa);
}

export function scopesOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  return a.some((left) => b.some((right) => globsIntersect(left, right)));
}

export interface SchedulerOptions {
  guards?: Partial<GuardConfig>;
}

export interface ClaimResult {
  ticket: Ticket;
  attempt: Attempt;
}

export type RunMode = "running" | "paused" | "aborted";

export class Scheduler {
  readonly guards: GuardConfig;
  /** Kill-switch state (§9): paused/aborted runs reject every claim until resumed. */
  mode: RunMode = "running";
  /** Run-level stop flag set when the escalation budget trips (§8.2). */
  runHalt: string | null = null;

  constructor(
    readonly store: TicketStore,
    readonly slots: TeamSlot[],
    options: SchedulerOptions = {},
  ) {
    this.guards = resolveGuards(options.guards);
  }

  /** pending -> ready when every dep is done; blocked escalation tickets when the parent FIX is done. */
  promote(): { promoted: string[]; unblocked: string[] } {
    const promoted: string[] = [];
    const unblocked: string[] = [];
    for (const ticket of this.store.tickets) {
      if (ticket.status !== "pending") continue;
      if (ticket.deps.every((dep) => this.store.get(dep)?.status === "done")) {
        this.store.transition(ticket.id, "ready", { note: "deps done" });
        promoted.push(ticket.id);
      }
    }
    for (const ticket of this.store.tickets) {
      if (ticket.status !== "blocked" || ticket.escalations !== 1 || !ticket.escalationFix) continue;
      if ((ticket.failures ?? 0) >= this.guards.attemptRetries) continue;
      const fix = this.store.get(ticket.escalationFix);
      if (fix?.status === "done") {
        this.store.updateTicket(ticket.id, { escalationFix: null }, { audit: false });
        this.store.transition(ticket.id, "ready", { note: `escalation ${fix.id} done` });
        unblocked.push(ticket.id);
      }
    }
    return { promoted, unblocked };
  }

  /**
   * Ready tickets in claim order: weight desc, then id. Deps already gated the
   * promotion; this only reorders tickets that are ready.
   */
  readyByWeight(): Ticket[] {
    return this.store.tickets
      .filter((ticket) => ticket.status === "ready")
      .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0) || a.id.localeCompare(b.id));
  }

  /** Matching first: scope must intersect, skill overlap breaks ties, idle slots next (§4.2). */
  pickSlot(ticketOrId: string | Ticket): TeamSlot | undefined {
    const ticket = typeof ticketOrId === "string" ? this.store.get(ticketOrId) : ticketOrId;
    if (!ticket) return undefined;
    const busy = new Set(this.store.openAttempts().map((attempt) => attempt.slot));
    const skillScore = (slot: TeamSlot): number =>
      (ticket.skills ?? []).some((skill) => slot.skills.includes(skill)) ? 1 : 0;
    // Specialized scopes (server/**) beat catch-alls (**): the catch-all leader
    // slot must not starve scoped specialists (bug: leader claimed everything).
    const specificity = (slot: TeamSlot): number =>
      slot.scope.length > 0 && !slot.scope.includes("**") ? 1 : 0;
    return this.slots
      .filter((slot) => slot.scope.length === 0 || scopesOverlap(slot.scope, ticket.scope))
      .sort(
        (a, b) =>
          specificity(b) - specificity(a) ||
          skillScore(b) - skillScore(a) ||
          Number(busy.has(a.slot)) - Number(busy.has(b.slot)),
      )[0];
  }

  async claim(ticketId: string, slotName?: string): Promise<ClaimResult> {
    if (this.mode !== "running") {
      throw new GuardTrippedError(`run is ${this.mode}; dispatch is stopped`);
    }
    if (this.runHalt) throw new GuardTrippedError(this.runHalt);
    const ticket = this.store.require(ticketId);
    if (ticket.status !== "ready") {
      throw new ClaimRejectedError(`${ticketId} is ${ticket.status}, not ready`);
    }
    if (openAttemptsExceeded(this.store.openAttempts().length, this.guards)) {
      this.store.audit.append({
        type: "guard-trip",
        ticket: ticketId,
        note: `maxOpenAttempts ${this.guards.maxOpenAttempts} reached`,
      });
      throw new GuardTrippedError(`maxOpenAttempts ${this.guards.maxOpenAttempts} reached`);
    }
    const slot = this.resolveSlot(ticket, slotName);
    const conflict = this.store.tickets.find(
      (other) =>
        other.id !== ticket.id &&
        other.status === "in_progress" &&
        scopesOverlap(other.scope, ticket.scope),
    );
    if (conflict) {
      throw new ClaimRejectedError(
        `${ticketId} scope overlaps in-progress ${conflict.id}; not parallel-safe`,
      );
    }
    this.store.transition(ticketId, "in_progress", { audit: false });
    return { ticket, attempt: this.openAttempt(ticket, slot) };
  }

  private resolveSlot(ticket: Ticket, slotName?: string): TeamSlot {
    if (slotName) {
      const slot = this.slots.find((candidate) => candidate.slot === slotName);
      if (!slot) throw new ClaimRejectedError(`unknown slot ${slotName}`);
      if (slot.scope.length > 0 && !scopesOverlap(slot.scope, ticket.scope)) {
        throw new ClaimRejectedError(`slot ${slotName} scope does not cover ${ticket.id}`);
      }
      return slot;
    }
    const slot = this.pickSlot(ticket);
    if (!slot) throw new ClaimRejectedError(`no slot scope matches ${ticket.id}`);
    return slot;
  }

  private openAttempt(ticket: Ticket, slot: TeamSlot): Attempt {
    const attempt: Attempt = {
      attempt_id: randomUUID(),
      ticket: ticket.id,
      slot: slot.slot,
      startedAt: new Date().toISOString(),
      status: "open",
    };
    this.store.updateTicket(
      ticket.id,
      {
        assignee: slot.slot,
        branch: ticket.branch || branchFor(ticket.id),
        attemptId: attempt.attempt_id,
      },
      { audit: false },
    );
    return this.store.addAttempt(attempt);
  }

  private requireOpen(ticketId: string, attemptId: string): { ticket: Ticket; attempt: Attempt } {
    const ticket = this.store.require(ticketId);
    if (ticket.status !== "in_progress") {
      throw new StaleAttemptError(`${ticketId} is ${ticket.status}, not in_progress`);
    }
    const attempt = this.store.findAttempt(attemptId);
    if (!attempt || attempt.ticket !== ticketId) {
      throw new StaleAttemptError(`unknown attempt ${attemptId} for ${ticketId}`);
    }
    if (attempt.status !== "open") {
      throw new StaleAttemptError(`attempt ${attemptId} is ${attempt.status}`);
    }
    if (ticket.attemptId !== attemptId) {
      throw new StaleAttemptError(`attempt ${attemptId} is no longer current for ${ticketId}`);
    }
    return { ticket, attempt };
  }

  /** Success = commits exist and criteria passed: in_progress -> review; otherwise retry/block. */
  complete(ticketId: string, attemptId: string, result: ExecutorResult): Ticket {
    const { ticket, attempt } = this.requireOpen(ticketId, attemptId);
    if (!result.ok || result.commits.length === 0) {
      return this.recordFailure(
        ticket,
        attempt,
        result.finding ?? (result.ok ? "executor produced no commits" : "acceptance criteria failed"),
      );
    }
    this.store.closeAttempt(attempt.attempt_id, "done", result.finding, { audit: false });
    this.store.updateTicket(
      ticket.id,
      { commits: [...ticket.commits, ...result.commits], attemptId: null },
      { audit: false },
    );
    return this.store.transition(ticket.id, "review", {
      attempt_id: attempt.attempt_id,
      note: result.finding,
    });
  }

  fail(ticketId: string, attemptId: string, finding: string): Ticket {
    const { ticket, attempt } = this.requireOpen(ticketId, attemptId);
    return this.recordFailure(ticket, attempt, finding);
  }

  /** Human decision: a blocked ticket re-enters the queue (blocked -> ready).
   *  This is the recovery verb for refused merges and resolved FIX parents —
   *  without it, blocked is a terminal dead-end requiring re-filing and a
   *  fresh approval gate on already-approved work. */
  unblock(ticketId: string, reason: string): Ticket {
    const ticket = this.store.require(ticketId);
    if (ticket.status !== "blocked") {
      throw new AgencyError(`${ticketId} is ${ticket.status}, not blocked`);
    }
    if (ticket.attemptId && this.store.findAttempt(ticket.attemptId)?.status === "open") {
      throw new AgencyError(`${ticketId} still has an open attempt; revoke it first`);
    }
    this.store.updateTicket(ticket.id, { attemptId: null }, { audit: false });
    return this.store.transition(ticketId, "ready", { note: `unblocked: ${reason}` });
  }

  /** Guard trip (timeout/cost): close the attempt, block the ticket, one audit event. */
  parkAttempt(ticketId: string, attemptId: string, finding: string): Ticket {    const { ticket, attempt } = this.requireOpen(ticketId, attemptId);
    this.store.closeAttempt(attempt.attempt_id, "failed", finding, { audit: false });
    this.store.updateTicket(ticket.id, { attemptId: null }, { audit: false });
    return this.store.transition(ticket.id, "blocked", {
      attempt_id: attempt.attempt_id,
      event: "guard-trip",
      note: finding,
    });
  }

  /** Stop dispatch; open attempts drain until their next report (§9). */
  pause(note = "paused by human"): void {
    this.mode = "paused";
    this.store.audit.append({ type: "update", note });
  }

  /** Revoke every open attempt and block its ticket; resume needs a reason (§9). */
  abort(note = "aborted by human"): string[] {
    this.mode = "aborted";
    this.store.audit.append({ type: "update", note });
    const parked: string[] = [];
    for (const attempt of this.store.openAttempts()) {
      this.store.closeAttempt(attempt.attempt_id, "revoked", note, { audit: false });
      const ticket = this.store.get(attempt.ticket);
      if (ticket?.status === "in_progress") {
        this.store.transition(ticket.id, "blocked", {
          attempt_id: attempt.attempt_id,
          note: `${note}; explicit resume required`,
        });
      }
      parked.push(attempt.ticket);
    }
    return parked;
  }

  resume(reason: string): void {
    if (!reason.trim()) throw new AgencyError("resume requires a non-empty reason");
    this.mode = "running";
    this.runHalt = null;
    this.store.audit.append({ type: "update", note: `resumed: ${reason}` });
  }

  private recordFailure(ticket: Ticket, attempt: Attempt, finding: string): Ticket {
    this.store.closeAttempt(attempt.attempt_id, "failed", finding, { audit: false });
    const failures = (ticket.failures ?? 0) + 1;
    this.store.updateTicket(ticket.id, { attemptId: null, failures }, { audit: false });
    if (failures >= this.guards.attemptRetries) {
      return this.store.transition(ticket.id, "blocked", {
        attempt_id: attempt.attempt_id,
        event: "block",
        note: `poison-pill: failed ${failures}/${this.guards.attemptRetries} attempts; requires human`,
      });
    }
    return this.store.transition(ticket.id, "ready", {
      attempt_id: attempt.attempt_id,
      note: `attempt failed (${failures}/${this.guards.attemptRetries}); retrying: ${finding}`,
    });
  }

  /** Revokes the stale attempt so late writes with its id are rejected (§4.4). */
  async reassign(ticketId: string, slotName: string): Promise<ClaimResult> {
    const ticket = this.store.require(ticketId);
    if (ticket.status !== "in_progress") {
      throw new StaleAttemptError(`${ticketId} is ${ticket.status}, not in_progress`);
    }
    const slot = this.resolveSlot(ticket, slotName);
    const current = ticket.attemptId ? this.store.findAttempt(ticket.attemptId) : undefined;
    if (current?.status === "open") {
      this.store.closeAttempt(current.attempt_id, "revoked", "reassigned", { audit: false });
    }
    return { ticket, attempt: this.openAttempt(ticket, slot) };
  }

  escalate(
    ticketId: string,
    attemptId: string,
    finding: string,
  ): { ticket: Ticket; fix: Ticket } {
    const { ticket, attempt } = this.requireOpen(ticketId, attemptId);
    if (ticket.escalations >= 1) {
      this.store.closeAttempt(attempt.attempt_id, "failed", finding, { audit: false });
      this.store.updateTicket(ticket.id, { escalationFix: null }, { audit: false });
      this.store.transition(ticket.id, "blocked", {
        attempt_id: attempt.attempt_id,
        event: "block",
        note: `second escalation rejected; requires human: ${finding}`,
      });
      throw new EscalationCapError(`${ticketId} already has an escalation; blocked for human`);
    }
    const escalatedCount = this.store.tickets.filter((other) => other.escalations > 0).length;
    if (escalationBudgetExceeded(escalatedCount, this.guards)) {
      this.runHalt = `escalation budget ${this.guards.escalationBudget} exhausted; run needs the human`;
      this.store.closeAttempt(attempt.attempt_id, "failed", finding, { audit: false });
      this.store.transition(ticket.id, "blocked", {
        attempt_id: attempt.attempt_id,
        event: "block",
        note: `escalation budget ${this.guards.escalationBudget} exhausted; run needs the human`,
      });
      this.store.audit.append({
        type: "guard-trip",
        ticket: ticketId,
        attempt_id: attempt.attempt_id,
        note: "escalationBudget reached",
      });
      throw new GuardTrippedError("escalation budget exhausted");
    }
    const fix = this.store.create(
      {
        prefix: "fix",
        name: finding,
        title: `Fix prerequisite: ${finding}`,
        deps: [...ticket.deps],
        scope: [...ticket.scope],
        acceptance: [...ticket.acceptance],
        parent: ticket.id,
      },
      { audit: false },
    );
    this.store.updateTicket(ticket.id, { escalations: 1, escalationFix: fix.id }, { audit: false });
    this.store.closeAttempt(attempt.attempt_id, "failed", finding, { audit: false });
    this.store.transition(ticket.id, "blocked", {
      attempt_id: attempt.attempt_id,
      event: "escalate",
      note: `escalated to ${fix.id}: ${finding}`,
    });
    return { ticket, fix };
  }

  /**
   * Restart reconciliation (§4.1, §9): done tickets without their branch regress to
   * blocked, and every in-flight ticket gets a fresh attempt id.
   */
  reconcile(options: { branchExists: (branch: string) => boolean }): {
    blocked: string[];
    reentered: string[];
  } {
    const blocked: string[] = [];
    const reentered: string[] = [];
    const inProgress = new Set(
      this.store.tickets.filter((ticket) => ticket.status === "in_progress").map((ticket) => ticket.id),
    );
    for (const attempt of this.store.attempts) {
      if (attempt.status !== "open") continue;
      const owner = this.store.get(attempt.ticket);
      // Any open attempt that is not the ticket's current one is a crash leftover (double-claim risk).
      if (!inProgress.has(attempt.ticket) || owner?.attemptId !== attempt.attempt_id) {
        this.store.closeAttempt(
          attempt.attempt_id,
          "revoked",
          inProgress.has(attempt.ticket) ? "restart: superseded attempt" : "orphan attempt after restart",
          { audit: false },
        );
      }
    }
    for (const ticket of [...this.store.tickets]) {
      if (ticket.status === "done" && !options.branchExists(ticket.branch)) {
        this.store.transition(ticket.id, "blocked", {
          note: `reconcile: branch ${ticket.branch} is missing`,
        });
        blocked.push(ticket.id);
        continue;
      }
      if (ticket.status !== "in_progress") continue;
      const current = ticket.attemptId ? this.store.findAttempt(ticket.attemptId) : undefined;
      if (current?.status === "open") {
        this.store.closeAttempt(current.attempt_id, "revoked", "restart: fresh attempt", {
          audit: false,
        });
      }
      const slot =
        this.slots.find((candidate) => candidate.slot === ticket.assignee) ?? this.pickSlot(ticket);
      if (!slot) {
        this.store.transition(ticket.id, "blocked", {
          note: "reconcile: no slot available for re-entry",
        });
        blocked.push(ticket.id);
        continue;
      }
      this.openAttempt(ticket, slot);
      reentered.push(ticket.id);
    }
    return { blocked, reentered };
  }
}
