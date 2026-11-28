export interface GuardConfig {
  ticketTimeoutMin: number;
  acceptanceCmdTimeoutSec: number;
  escalationBudget: number;
  attemptRetries: number;
  maxOpenAttempts: number;
  /** Per-ticket and per-run spend budgets in USD (§8.2); token counts are secondary display. */
  ticketBudgetUsd: number;
  runBudgetUsd: number;
  /** Full-suite commands run on the merged tree (§4.3); empty disables the extra gate. */
  integrationTestCommands: string[];
}

export const DEFAULT_GUARDS: GuardConfig = {
  ticketTimeoutMin: 20,
  acceptanceCmdTimeoutSec: 300,
  escalationBudget: 3,
  attemptRetries: 2,
  maxOpenAttempts: 4,
  ticketBudgetUsd: 5,
  runBudgetUsd: 25,
  integrationTestCommands: [],
};

export function resolveGuards(partial: Partial<GuardConfig> = {}): GuardConfig {
  return { ...DEFAULT_GUARDS, ...partial };
}

/** Pure check; P2 applies this to live attempts. */
export function attemptTimedOut(
  startedAt: string | number,
  guards: GuardConfig,
  now: number = Date.now(),
): boolean {
  const start = typeof startedAt === "number" ? startedAt : Date.parse(startedAt);
  return now - start > guards.ticketTimeoutMin * 60_000;
}

/** Pure check; P2 applies this around each acceptance command. */
export function commandTimedOut(
  startedAt: string | number,
  guards: GuardConfig,
  now: number = Date.now(),
): boolean {
  const start = typeof startedAt === "number" ? startedAt : Date.parse(startedAt);
  return now - start > guards.acceptanceCmdTimeoutSec * 1_000;
}

export function isPoisonPill(failures: number, guards: GuardConfig): boolean {
  return failures >= guards.attemptRetries;
}

export function openAttemptsExceeded(openCount: number, guards: GuardConfig): boolean {
  return openCount >= guards.maxOpenAttempts;
}

export function escalationBudgetExceeded(count: number, guards: GuardConfig): boolean {
  return count >= guards.escalationBudget;
}

export interface RecordedCost {
  usd: number;
  tokens?: number;
}

/** Pure budget check; the caller parks the attempt when this returns false. */
export function withinBudget(
  recorded: RecordedCost,
  guards: GuardConfig,
  scope: "ticket" | "run" = "ticket",
): boolean {
  const budget = scope === "ticket" ? guards.ticketBudgetUsd : guards.runBudgetUsd;
  return recorded.usd <= budget;
}
