import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  abortMerge,
  branchExists,
  deleteBranch,
  git,
  merge,
  worktreeAdd,
  worktreeRemove,
} from "./git.js";
import { LockHeldError, StateLock } from "./lock.js";
import { branchFor, type TicketStore } from "./store.js";
import type { Ticket } from "./types.js";

export interface WorktreeOptions {
  repo: string;
  /** Defaults to `<stateDir>/worktrees`; one directory per ticket id. */
  worktreesDir?: string;
  integrationBranch?: string;
}

export interface WorktreeResult {
  ok: boolean;
  path: string;
  branch: string;
  /** True when an existing worktree for the ticket was kept instead of recreated. */
  reused?: boolean;
  finding?: string;
}

export function ticketWorktreePath(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): string {
  const safeId = ticketId.replace(/[^A-Za-z0-9._-]+/g, "-");
  return join(options.worktreesDir ?? join(store.stateDir, "worktrees"), safeId);
}

/** In-process queue; the StateLock below still guards against other processes. */
let worktreeQueue: Promise<unknown> = Promise.resolve();

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = worktreeQueue.then(task, task);
  worktreeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** A directory counts as reusable only when it is a worktree already on the ticket branch. */
async function reusable(path: string, branch: string): Promise<boolean> {
  if (!existsSync(path)) return false;
  const head = await git(["rev-parse", "--abbrev-ref", "HEAD"], path);
  return head.code === 0 && head.stdout.trim() === branch;
}

/** Drop a stale registration and branch left by a crashed attempt. */
async function cleanup(repo: string, path: string, branch: string): Promise<void> {
  await worktreeRemove(repo, path);
  if (await branchExists(repo, branch)) await deleteBranch(repo, branch);
}

function acquire(store: TicketStore): StateLock {
  const lock = new StateLock(join(store.stateDir, "worktree.lock"));
  lock.acquire();
  return lock;
}

/**
 * Create the ticket worktree from integration, then merge every completed dep branch
 * into it so the ticket builds on real code (§4.2). A base-merge conflict is returned
 * as a failure; the caller files the FIX ticket. Creating a worktree mutates the shared
 * repo metadata, so dispatchers serialize on `stateDir/worktree.lock`.
 */
export function createTicketWorktree(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): Promise<WorktreeResult> {
  return serialized(() => createTicketWorktreeLocked(store, ticketId, options));
}

async function createTicketWorktreeLocked(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): Promise<WorktreeResult> {
  const ticket: Ticket = store.require(ticketId);
  const integration = options.integrationBranch ?? "integration";
  const branch = ticket.branch || branchFor(ticket.id);
  const path = ticketWorktreePath(store, ticketId, options);

  if (await reusable(path, branch)) return { ok: true, path, branch, reused: true };

  let lock: StateLock;
  try {
    lock = acquire(store);
  } catch (error) {
    if (error instanceof LockHeldError) {
      return { ok: false, path, branch, finding: `worktree lock held: ${error.message}` };
    }
    throw error;
  }
  try {
    // Re-check under the lock: another dispatcher may have created it meanwhile.
    if (await reusable(path, branch)) return { ok: true, path, branch, reused: true };

    mkdirSync(dirname(path), { recursive: true });
    await cleanup(options.repo, path, branch);
    await worktreeAdd(options.repo, path, branch, integration);

    for (const depId of ticket.deps) {
      const dep = store.get(depId);
      if (dep?.status !== "done") continue;
      // squash merges delete dep branches; a missing branch string must not
      // reach git exec (host surfaces it as an opaque "paths[0]" validation).
      if (!dep.branch) {
        const finding = `base-merge: completed dep ${dep.id} has no branch recorded`;
        await cleanup(options.repo, path, branch);
        return { ok: false, path, branch, finding };
      }
      if (!(await branchExists(options.repo, dep.branch))) {
        const finding = `base-merge: completed dep ${dep.id} branch ${dep.branch} is missing`;
        await cleanup(options.repo, path, branch);
        return { ok: false, path, branch, finding };
      }
      const result = await merge(path, dep.branch);
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout).trim().slice(0, 1200);
        await abortMerge(path);
        await cleanup(options.repo, path, branch);
        return { ok: false, path, branch, finding: `base-merge conflict merging ${dep.branch}: ${detail}` };
      }
    }
    return { ok: true, path, branch };
  } finally {
    lock.release();
  }
}

/** Remove the ticket worktree at merge or abort; the branch is kept for history and reconcile. */
export async function removeTicketWorktree(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): Promise<void> {
  store.require(ticketId);
  await worktreeRemove(options.repo, ticketWorktreePath(store, ticketId, options));
}
