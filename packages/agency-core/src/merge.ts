import { join } from "node:path";
import { runAcceptance, type AcceptanceResult } from "./acceptance.js";
import {
  abortMerge,
  branchExists,
  checkout,
  diffNames,
  git,
  resetHard,
  revParse,
} from "./git.js";
import { DEFAULT_GUARDS } from "./guards.js";
import { LockHeldError, StateLock } from "./lock.js";
import type { TicketStore } from "./store.js";
import { AgencyError, TICKET_ID_PATTERN, type Ticket } from "./types.js";
import { removeTicketWorktree } from "./worktrees.js";

export interface MergeOptions {
  repo: string;
  integrationBranch?: string;
  acceptanceCmdTimeoutSec: number;
  /** Full integration suite commands; defaults to the guards config. */
  integrationTests?: string[];
  /** Defaults to `<stateDir>/worktrees`; must match the dispatch path. */
  worktreesDir?: string;
}

export interface MergeFailure {
  command: string;
  code: number | null;
  timedOut: boolean;
  output: string;
}

export interface MergeResult {
  ok: boolean;
  ticket: Ticket;
  commit?: string;
  finding?: string;
  failure?: MergeFailure;
  scopeViolations?: string[];
}

function escapeChar(char: string): string {
  return /[|\\{}()[\]^$+*?.]/.test(char) ? `\\${char}` : char;
}

/** Minimal glob matcher for scope audit: `**`, `*`, `?` (§8.3). */
export function matchesScope(file: string, glob: string): boolean {
  const pattern = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let regex = "";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index++;
        if (pattern[index + 1] === "/") {
          index++;
          regex += "(?:.*/)?";
        } else {
          regex += ".*";
        }
      } else {
        regex += "[^/]*";
      }
    } else if (char === "?") {
      regex += "[^/]";
    } else {
      regex += escapeChar(char);
    }
  }
  return new RegExp(`^${regex}$`).test(file);
}

function block(store: TicketStore, ticketId: string, finding: string): Ticket {
  return store.transition(ticketId, "blocked", { note: finding });
}

/** Subject for the single commit a ticket squash-merge lands on integration. */
export function ticketSquashMessage(ticket: Ticket): string {
  if (!TICKET_ID_PATTERN.test(ticket.id)) {
    throw new AgencyError(`invalid ticket id ${ticket.id}`);
  }
  const id = ticket.id.replace(/^\//, "");
  const prefix = id.slice(0, id.indexOf("-"));
  return `${prefix}: ${ticket.title} (${id})`;
}

/** Subject for the once-per-sprint squash of integration into main. */
export function squashSprintMessage(n: number, summary: string, count: number): string {
  return `feat: sprint ${n} — ${summary} (${count} tickets)`;
}

/** In-process merge queue; the StateLock below still guards against other processes. */
let mergeQueue: Promise<unknown> = Promise.resolve();

function serializedMerge<T>(task: () => Promise<T>): Promise<T> {
  const run = mergeQueue.then(task, task);
  mergeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Squash the ticket branch onto integration as one commit and run the ticket
 * criteria plus the full integration suite on the staged tree (§4.3). Any
 * failure is reverted atomically and the ticket returns blocked with the failure
 * detail. Merges queue in-process and then hold their own lock, so two drivers
 * never rewrite the integration tree at once and concurrent merges both land.
 */
export function mergeTicket(
  store: TicketStore,
  ticketId: string,
  options: MergeOptions,
): Promise<MergeResult> {
  return serializedMerge(() => mergeTicketLocked(store, ticketId, options));
}

async function mergeTicketLocked(
  store: TicketStore,
  ticketId: string,
  options: MergeOptions,
): Promise<MergeResult> {
  const ticket = store.require(ticketId);
  if (ticket.status !== "review") {
    throw new AgencyError(`${ticketId} is ${ticket.status}, not review`);
  }

  const lock = new StateLock(join(store.stateDir, "merge.lock"));
  try {
    lock.acquire();
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    const finding = `merge refused: ${error.message}`;
    return { ok: false, ticket: block(store, ticketId, finding), finding };
  }

  // A merge owns the working tree for the whole gate, so keep the heartbeat
  // live; a crash still leaves a lock that goes stale after staleAfterSec.
  // This is a separate file from state.lock so ticket writes stay available.
  const beat = setInterval(() => lock.heartbeat(), Math.max(1_000, (lock.staleAfterSec * 1_000) / 3));
  beat.unref();
  try {
    return await mergeLocked(store, ticket, options);
  } finally {
    clearInterval(beat);
    lock.release();
  }
}

async function mergeLocked(
  store: TicketStore,
  ticket: Ticket,
  options: MergeOptions,
): Promise<MergeResult> {
  const ticketId = ticket.id;
  const integration = options.integrationBranch ?? "integration";
  const branch = ticket.branch;

  if (!(await branchExists(options.repo, branch))) {
    const finding = `merge refused: branch ${branch} is missing`;
    return { ok: false, ticket: block(store, ticketId, finding), finding };
  }

  const changed = await diffNames(options.repo, integration, branch);
  const violations = changed.filter(
    (file) => !ticket.scope.some((glob) => matchesScope(file, glob)),
  );
  if (violations.length > 0) {
    const finding = `scope audit failed; out-of-scope: ${violations.join(", ")}`;
    return {
      ok: false,
      ticket: block(store, ticketId, finding),
      finding,
      scopeViolations: violations,
    };
  }

  const message = ticketSquashMessage(ticket);
  const preMerge = await revParse(options.repo, integration);
  try {
    await checkout(options.repo, integration);
  } catch (error) {
    const finding = `merge refused: cannot check out ${integration}: ${(error as Error).message}`;
    return { ok: false, ticket: block(store, ticketId, finding), finding };
  }

  // Squash leaves the branch diff staged, so the gate sees the same tree the
  // old --no-ff merge produced while integration gains no merge bubble.
  const squashed = await git(["merge", "--squash", branch], options.repo);
  if (squashed.code !== 0) {
    await revert(options.repo, preMerge);
    const detail = (squashed.stderr || squashed.stdout).trim().slice(0, 1500);
    const finding = `merge conflict merging ${branch}: ${detail}`;
    return { ok: false, ticket: block(store, ticketId, finding), finding };
  }

  const acceptance = await runAcceptance(ticket.acceptance, options.repo, {
    timeoutSec: options.acceptanceCmdTimeoutSec,
  });
  if (!acceptance.ok) {
    await revert(options.repo, preMerge);
    return gateFailure(store, ticketId, acceptance, "ticket acceptance");
  }

  const integrationTests = options.integrationTests ?? DEFAULT_GUARDS.integrationTestCommands;
  const suite = await runAcceptance(integrationTests, options.repo, {
    timeoutSec: options.acceptanceCmdTimeoutSec,
  });
  if (!suite.ok) {
    await revert(options.repo, preMerge);
    return gateFailure(store, ticketId, suite, "integration suite");
  }

  const committed = await git(
    ["commit", "--no-verify", "--allow-empty", "-m", message],
    options.repo,
  );
  if (committed.code !== 0) {
    await revert(options.repo, preMerge);
    const detail = (committed.stderr || committed.stdout).trim().slice(0, 1500);
    const finding = `squash commit failed: ${detail}`;
    return { ok: false, ticket: block(store, ticketId, finding), finding };
  }

  const commit = await revParse(options.repo, "HEAD");
  await removeTicketWorktree(store, ticketId, {
    repo: options.repo,
    worktreesDir: options.worktreesDir,
    integrationBranch: integration,
  });
  return {
    ok: true,
    ticket: store.transition(ticketId, "done", { note: `merged ${commit}` }),
    commit,
  };
}

async function revert(repo: string, preMerge: string): Promise<void> {
  await abortMerge(repo);
  await resetHard(repo, preMerge);
}

function gateFailure(
  store: TicketStore,
  ticketId: string,
  result: AcceptanceResult,
  phase: string,
): MergeResult {
  const failed = result.failed;
  const finding = `${phase} failed after merge: ${result.finding ?? "unknown failure"}`;
  return {
    ok: false,
    ticket: block(store, ticketId, finding),
    finding,
    failure: failed
      ? {
          command: failed.command,
          code: failed.code,
          timedOut: failed.timedOut,
          output: failed.output,
        }
      : undefined,
  };
}
