import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PreFlightResult {
  dir: string;
  integrationBranch: string;
  isRepo: boolean;
  hasCommits: boolean;
  hasIntegrationBranch: boolean;
  githubLoggedIn: boolean;
  githubAccount?: string;
  /** Human decisions required before any dispatch; each names its remedy. */
  blockers: string[];
  /** Informational lines (proposed repo name, account, etc.). */
  notes: string[];
}

export async function gitIsRepo(dir: string): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function gitHasCommits(dir: string): Promise<boolean> {
  try {
    await run("git", ["rev-parse", "HEAD"], { cwd: dir });
    return true;
  } catch {
    return false;
  }
}

export async function gitHasBranch(dir: string, branch: string): Promise<boolean> {
  try {
    await run("git", ["rev-parse", "--verify", `refs/heads/${branch}`], { cwd: dir });
    return true;
  } catch {
    return false;
  }
}

/** Parse `gh auth status` output; exported for tests (no network, no gh needed). */
export function parseGhAuthStatus(text: string): { loggedIn: boolean; account?: string } {
  const m = /Logged in to github\.com(?: as| account) ([^\s]+)/.exec(text);
  return m ? { loggedIn: true, account: m[1] } : { loggedIn: false };
}

export async function ghAuth(): Promise<{ loggedIn: boolean; account?: string }> {
  try {
    const { stdout } = await run("gh", ["auth", "status"]);
    return parseGhAuthStatus(stdout);
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    return parseGhAuthStatus(stderr);
  }
}

/**
 * Validate everything an agency run needs BEFORE staging or dispatching:
 * git repo with commits, the integration branch, and a GitHub login (for the
 * publish proposal). Blockers are human decisions — the caller must ask the
 * user and wait (blocking), never resolve them silently.
 */
export async function preFlight(dir: string, integrationBranch: string): Promise<PreFlightResult> {
  const isRepo = await gitIsRepo(dir);
  const hasCommits = isRepo && (await gitHasCommits(dir));
  const hasIntegrationBranch = hasCommits && (await gitHasBranch(dir, integrationBranch));
  const gh = await ghAuth();
  const proposedRepoName = basename(dir);
  const blockers: string[] = [];
  const notes: string[] = [];

  if (!isRepo) {
    blockers.push(
      `workspace ${dir} is not a git repository. Ask the user to approve initializing it: ` +
        `git init -b ${integrationBranch} + an initial commit.`,
    );
  } else if (!hasCommits) {
    blockers.push(
      "the repository has no commits yet. Ask the user to approve an initial commit " +
        `on ${integrationBranch}.`,
    );
  } else if (!hasIntegrationBranch) {
    blockers.push(
      `branch "${integrationBranch}" does not exist. Ask the user to approve creating it from HEAD.`,
    );
  }

  if (gh.loggedIn) {
    notes.push(`GitHub: logged in as ${gh.account}.`);
    notes.push(`Proposed GitHub repo name (folder name): ${proposedRepoName}.`);
  } else {
    blockers.push(
      "GitHub: not logged in (gh auth status failed). Ask the user (blocking) to run " +
        "`gh auth login`, or to continue without a GitHub remote.",
    );
  }

  return {
    dir,
    integrationBranch,
    isRepo,
    hasCommits,
    hasIntegrationBranch,
    githubLoggedIn: gh.loggedIn,
    githubAccount: gh.account,
    blockers,
    notes,
  };
}

/**
 * Apply the git remedies the user approved: init with the integration branch
 * as initial branch, make an initial commit when HEAD is unborn, create the
 * integration branch from HEAD when missing. Never force, never delete.
 */
export async function initGitWorkspace(dir: string, integrationBranch: string): Promise<void> {
  if (!(await gitIsRepo(dir))) {
    await run("git", ["init", "-b", integrationBranch], { cwd: dir });
  }
  if (!(await gitHasCommits(dir))) {
    await run("git", ["add", "-A"], { cwd: dir });
    try {
      await run("git", ["commit", "-m", "agency: initial commit"], { cwd: dir });
    } catch {
      // nothing staged (empty workspace): the PM stages files first via tickets
    }
  }
  if ((await gitHasCommits(dir)) && !(await gitHasBranch(dir, integrationBranch))) {
    await run("git", ["branch", integrationBranch], { cwd: dir });
  }
}
