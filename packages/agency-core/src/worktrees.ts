import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  abortMerge,
  branchExists,
  deleteBranch,
  merge,
  worktreeAdd,
  worktreeRemove,
} from "./git.js";
import { branchFor, type TicketStore } from "./store.js";
import type { Ticket } from "./types.js";

export interface WorktreeOptions {
  repo: string;
  worktreesDir: string;
  integrationBranch?: string;
}

export interface WorktreeResult {
  ok: boolean;
  path: string;
  branch: string;
  finding?: string;
}

function worktreePath(worktreesDir: string, branch: string): string {
  return join(worktreesDir, branch.replace(/[^A-Za-z0-9._-]+/g, "-"));
}

async function cleanup(repo: string, path: string, branch: string): Promise<void> {
  await worktreeRemove(repo, path);
  if (await branchExists(repo, branch)) await deleteBranch(repo, branch);
}

/**
 * Create the ticket worktree from integration, then merge every completed dep branch
 * into it so the ticket builds on real code (§4.2). A base-merge conflict is returned
 * as a failure; the caller files the FIX ticket.
 */
export async function createTicketWorktree(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): Promise<WorktreeResult> {
  const ticket: Ticket = store.require(ticketId);
  const integration = options.integrationBranch ?? "integration";
  const branch = ticket.branch || branchFor(ticket.id);
  const path = worktreePath(options.worktreesDir, branch);

  mkdirSync(options.worktreesDir, { recursive: true });
  await cleanup(options.repo, path, branch);
  await worktreeAdd(options.repo, path, branch, integration);

  for (const depId of ticket.deps) {
    const dep = store.get(depId);
    if (dep?.status !== "done") continue;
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
}

export async function removeTicketWorktree(
  store: TicketStore,
  ticketId: string,
  options: WorktreeOptions,
): Promise<void> {
  const ticket = store.require(ticketId);
  const branch = ticket.branch || branchFor(ticket.id);
  await cleanup(options.repo, worktreePath(options.worktreesDir, branch), branch);
}
