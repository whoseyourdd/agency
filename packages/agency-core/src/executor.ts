import type {
  Attempt,
  ExecutorContext,
  ExecutorResult,
  Ticket,
} from "./types.js";

export interface Executor {
  run(
    ticket: Ticket,
    attempt: Attempt,
    worktreePath: string,
    ctx: ExecutorContext,
  ): Promise<ExecutorResult>;
}

export type ScriptedScenario =
  | "succeed"
  | "fail-criteria"
  | "escalate"
  | "hang"
  | "out-of-scope-write"
  | "secret-commit";

export interface ScriptedCall {
  ticket: string;
  attempt: string;
  worktreePath: string;
}

/**
 * Fake executor for the P1/P2 failure matrix (§14.3): replays a script, never
 * calls a model. A scenario array is consumed in order, with the last one repeating.
 */
export class ScriptedExecutor implements Executor {
  readonly calls: ScriptedCall[] = [];
  private readonly script: ScriptedScenario[];

  constructor(script: ScriptedScenario | ScriptedScenario[] = "succeed") {
    this.script = Array.isArray(script) ? [...script] : [script];
    if (this.script.length === 0) this.script.push("succeed");
  }

  async run(
    ticket: Ticket,
    attempt: Attempt,
    worktreePath: string,
    _ctx: ExecutorContext,
  ): Promise<ExecutorResult> {
    this.calls.push({ ticket: ticket.id, attempt: attempt.attempt_id, worktreePath });
    const scenario =
      this.script.length > 1 ? (this.script.shift() as ScriptedScenario) : this.script[0];
    switch (scenario) {
      case "hang":
        return new Promise<ExecutorResult>(() => {});
      case "succeed":
        return { ok: true, commits: [`scripted-${ticket.id}`] };
      case "fail-criteria":
        return { ok: false, commits: [], finding: "acceptance criteria failed" };
      case "escalate":
        return { ok: false, commits: [], finding: "missing prerequisite (scripted escalation)" };
      case "out-of-scope-write":
        return {
          ok: true,
          commits: [`scripted-${ticket.id}`],
          finding: "commit touches files outside ticket scope",
        };
      case "secret-commit":
        return {
          ok: true,
          commits: [`scripted-${ticket.id}`],
          finding: "commit contains a secret-looking pattern",
        };
    }
  }
}
