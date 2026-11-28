import type { Board } from "./board.js";
import type { Scheduler } from "./scheduler.js";
import type { Ticket } from "./types.js";

export interface EscalationInput {
  ticketId: string;
  attemptId: string;
  finding: string;
  slot?: string;
}

export interface EscalationOutcome {
  ticket: Ticket;
  fix: Ticket;
}

function clip(text: string): string {
  return text.length > 1900 ? `${text.slice(0, 1900)}…` : text;
}

/**
 * File the FIX ticket through the scheduler (cap enforcement, parent link, block)
 * and post the finding with refs to the ticket thread (§4.5).
 */
export function escalate(
  scheduler: Scheduler,
  board: Board,
  input: EscalationInput,
): EscalationOutcome {
  const slot = input.slot ?? scheduler.store.require(input.ticketId).assignee ?? "executor";
  try {
    const { ticket, fix } = scheduler.escalate(input.ticketId, input.attemptId, input.finding);
    board.post(input.ticketId, {
      slot,
      kind: "finding",
      text: clip(input.finding),
      refs: [fix.id, input.ticketId],
    });
    return { ticket, fix };
  } catch (error) {
    board.post(input.ticketId, {
      slot,
      kind: "finding",
      text: clip(`escalation rejected: ${(error as Error).message}; ${input.finding}`),
      refs: [input.ticketId],
    });
    throw error;
  }
}

/** Re-entry: blocked parents whose FIX is done become ready again (§4.5). */
export function resumeParents(scheduler: Scheduler): string[] {
  return scheduler.promote().unblocked;
}
