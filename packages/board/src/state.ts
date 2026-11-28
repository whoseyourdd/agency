import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { createOpencodeClient, type AssistantMessage } from "@opencode-ai/sdk";
import {
  Board,
  TicketStore,
  resolveGuards,
  type Attempt,
  type BoardPost,
  type GuardConfig,
  type Ticket,
} from "agency-core";

const run = promisify(execFile);
const DEFAULT_OPENCODE_URL = "http://127.0.0.1:4096";
const SESSION_TITLE_PREFIX = "agency:";
const COST_TIMEOUT_MS = 2_000;
/** The dashboard graph shows the current run, not the whole repository history. */
const GIT_GRAPH_LIMIT = 25;

/** One commit row of `git log --all`, enough to draw the dashboard ladder. */
export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  parents: string[];
  refs: string[];
  date: string;
}

export interface CostUsage {
  usd: number;
  tokens: number;
}

/** Spend read from the slot sessions, plus the USD caps the guards enforce. */
export interface BoardCosts {
  available: boolean;
  tickets: Record<string, CostUsage>;
  run: CostUsage;
  guards: {
    ticketBudgetUsd: number;
    runBudgetUsd: number;
  };
  error?: string;
}

/** Everything the dashboard polls: disk truth plus live slot-session spend. */
export interface BoardState {
  generatedAt: string;
  tickets: Ticket[];
  attempts: Attempt[];
  threads: Record<string, BoardPost[]>;
  /** At most `GIT_GRAPH_LIMIT` commits, most recent first. */
  gitGraph: GitCommit[];
  /** Commits reachable from all refs, so the widget can flag a truncated graph. */
  gitGraphTotal: number;
  costs: BoardCosts;
}

export interface BoardStateOptions {
  repoRoot: string;
  /** Defaults to `.agency`, resolved against `repoRoot`. */
  stateDir?: string;
  /** Running OpenCode server whose slot sessions carry spend. */
  opencodeUrl?: string;
  /** Guard overrides for the budget caps; defaults to `DEFAULT_GUARDS`. */
  guards?: Partial<GuardConfig>;
}

export async function loadBoardState(options: BoardStateOptions): Promise<BoardState> {
  const repoRoot = resolve(options.repoRoot);
  const stateDir = resolve(repoRoot, options.stateDir ?? ".agency");
  const store = TicketStore.load(stateDir);
  const board = new Board(stateDir);
  const threads: Record<string, BoardPost[]> = {};
  for (const thread of board.threads()) threads[thread] = board.read(thread);
  const [git, costs] = await Promise.all([
    readGitGraph(repoRoot),
    readCosts(store.tickets, store.attempts, options),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    tickets: store.tickets.map((ticket) => ({ ...ticket, weight: ticket.weight ?? 0 })),
    attempts: store.attempts,
    threads,
    gitGraph: git.commits,
    gitGraphTotal: git.total,
    costs,
  };
}

async function readCosts(
  tickets: Ticket[],
  attempts: Attempt[],
  options: BoardStateOptions,
): Promise<BoardCosts> {
  const guards = resolveGuards(options.guards);
  const ticketCosts: Record<string, CostUsage> = {};
  for (const ticket of tickets) ticketCosts[ticket.id] = { usd: 0, tokens: 0 };
  const runCost: CostUsage = { usd: 0, tokens: 0 };
  const caps = { ticketBudgetUsd: guards.ticketBudgetUsd, runBudgetUsd: guards.runBudgetUsd };

  try {
    const client = createOpencodeClient({
      baseUrl: options.opencodeUrl ?? process.env.OPENCODE_URL ?? DEFAULT_OPENCODE_URL,
      directory: resolve(options.repoRoot),
      throwOnError: true,
    });
    const signal = AbortSignal.timeout(COST_TIMEOUT_MS);
    const sessions = (await client.session.list({ throwOnError: true, signal })).data;
    const slotSessions = sessions.filter((session) => session.title.startsWith(SESSION_TITLE_PREFIX));
    const histories = await Promise.all(
      slotSessions.map(async (session) => ({
        slot: session.title.slice(SESSION_TITLE_PREFIX.length),
        messages: (await client.session.messages({ path: { id: session.id }, throwOnError: true, signal }))
          .data,
      })),
    );

    const now = Date.now();
    for (const history of histories) {
      const slotAttempts = attempts.filter((attempt) => attempt.slot === history.slot);
      for (const entry of history.messages) {
        const message = entry.info;
        if (message.role !== "assistant") continue;
        const usage = messageUsage(message);
        addUsage(runCost, usage);
        const attempt = slotAttempts.find((candidate) => withinAttempt(message.time.created, candidate, now));
        if (!attempt) continue;
        const ticketCost = (ticketCosts[attempt.ticket] ??= { usd: 0, tokens: 0 });
        addUsage(ticketCost, usage);
      }
    }
    return { available: true, tickets: ticketCosts, run: runCost, guards: caps };
  } catch (error) {
    return {
      available: false,
      tickets: ticketCosts,
      run: runCost,
      guards: caps,
      error: error instanceof Error ? error.message : "cost source unavailable",
    };
  }
}

function messageUsage(message: AssistantMessage): CostUsage {
  const { input, output, reasoning, cache } = message.tokens;
  return {
    usd: message.cost,
    tokens: input + output + reasoning + cache.read + cache.write,
  };
}

function addUsage(total: CostUsage, usage: CostUsage): void {
  total.usd += usage.usd;
  total.tokens += usage.tokens;
}

function withinAttempt(createdAt: number, attempt: Attempt, now: number): boolean {
  const start = Date.parse(attempt.startedAt);
  const end = attempt.endedAt ? Date.parse(attempt.endedAt) : now;
  return createdAt >= start && createdAt <= end;
}

const FIELDS = "\x1f";

async function readGitGraph(repoRoot: string): Promise<{ commits: GitCommit[]; total: number }> {
  const pretty = ["%H", "%h", "%P", "%D", "%aI", "%s"].join(FIELDS);
  let stdout: string;
  try {
    ({ stdout } = await run(
      "git",
      ["-C", repoRoot, "log", "--all", "-n", String(GIT_GRAPH_LIMIT), "-z", `--pretty=format:${pretty}`],
      { maxBuffer: 4 * 1024 * 1024 },
    ));
  } catch {
    // No repo yet, or no commits: the dashboard shows an empty graph.
    return { commits: [], total: 0 };
  }
  const commits = stdout
    .split("\0")
    .filter((record) => record.length > 0)
    .map((record) => {
      const [hash, shortHash, parents, refs, date, subject] = record.split(FIELDS);
      return {
        hash: hash ?? "",
        shortHash: shortHash ?? "",
        parents: parents ? parents.split(" ").filter(Boolean) : [],
        refs: refs ? refs.split(", ").filter(Boolean) : [],
        date: date ?? "",
        subject: subject ?? "",
      };
    });
  return { commits, total: await readCommitTotal(repoRoot, commits.length) };
}

async function readCommitTotal(repoRoot: string, fallback: number): Promise<number> {
  try {
    const { stdout } = await run("git", ["-C", repoRoot, "rev-list", "--all", "--count"], {
      maxBuffer: 1024 * 1024,
    });
    const total = Number.parseInt(stdout.trim(), 10);
    return Number.isNaN(total) ? fallback : Math.max(total, fallback);
  } catch {
    return fallback;
  }
}
