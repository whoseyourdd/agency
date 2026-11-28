import { execFile, type ExecFileException } from "node:child_process";
import { rmSync } from "node:fs";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

const MAX_BUFFER = 16 * 1024 * 1024;

/** Run git with an argv array; ticket text is never interpolated into a shell (§8.1). */
/** Run git with an argv array; ticket text is never interpolated into a shell (§8.1).
 *  Args are validated first: a non-string element crashes inside the host's exec
 *  plumbing as an opaque validation error ("paths[0]"); here it becomes an
 *  actionable finding naming the exact position and value. */
export function git(args: string[], cwd: string): Promise<GitResult> {
  if (!Array.isArray(args) || !cwd) {
    return Promise.resolve({ code: 1, stdout: "", stderr: `git call rejected: args=${JSON.stringify(args)} cwd=${JSON.stringify(cwd)}` });
  }
  const bad = args.findIndex((arg) => typeof arg !== "string");
  if (bad !== -1) {
    return Promise.resolve({
      code: 1,
      stdout: "",
      stderr: `git ${args[0]}: args[${bad}] is ${args[bad] === undefined ? "undefined" : JSON.stringify(args[bad])} (full args: ${JSON.stringify(args)})`,
    });
  }
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, maxBuffer: MAX_BUFFER },
      (error: ExecFileException | null, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

export async function gitOk(args: string[], cwd: string): Promise<string> {
  const result = await git(args, cwd);
  if (result.code !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout.trim();
}

/** Init a repo on the integration branch with an initial empty commit so worktrees have a base. */
export async function initRepo(cwd: string, integrationBranch = "integration"): Promise<void> {
  await gitOk(["init", "-b", integrationBranch], cwd);
  await gitOk(["config", "user.email", "agency@example.invalid"], cwd);
  await gitOk(["config", "user.name", "agency"], cwd);
  await gitOk(["commit", "--allow-empty", "-m", "init"], cwd);
}

export async function worktreeAdd(
  repo: string,
  path: string,
  branch: string,
  base: string,
): Promise<void> {
  await gitOk(["worktree", "add", "-b", branch, path, base], repo);
}

/** Best-effort removal: force-remove the registration, then the directory and stale entries. */
export async function worktreeRemove(repo: string, path: string): Promise<void> {
  const result = await git(["worktree", "remove", "--force", path], repo);
  if (result.code !== 0) rmSync(path, { recursive: true, force: true });
  await git(["worktree", "prune"], repo);
}

export async function deleteBranch(repo: string, branch: string): Promise<void> {
  await git(["branch", "-D", branch], repo);
}

/** Stage the given files and commit; returns the commit hash. */
export async function commit(cwd: string, message: string, files: string[]): Promise<string> {
  if (files.length > 0) await gitOk(["add", "--", ...files], cwd);
  await gitOk(
    ["commit", "--no-verify", ...(files.length === 0 ? ["--allow-empty"] : []), "-m", message],
    cwd,
  );
  return revParse(cwd, "HEAD");
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  const result = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd);
  return result.code === 0;
}

export function merge(repo: string, branch: string): Promise<GitResult> {
  return git(["merge", "--no-ff", "--no-edit", branch], repo);
}

export async function abortMerge(repo: string): Promise<void> {
  await git(["merge", "--abort"], repo);
}

export async function diffNames(repo: string, base: string, head: string): Promise<string[]> {
  const output = await gitOk(["diff", "--name-only", `${base}...${head}`], repo);
  return output.split("\n").filter((line) => line.trim().length > 0);
}

export async function revParse(repo: string, ref: string): Promise<string> {
  return gitOk(["rev-parse", ref], repo);
}

export async function checkout(repo: string, branch: string): Promise<void> {
  await gitOk(["checkout", branch], repo);
}

export async function resetHard(repo: string, ref: string): Promise<void> {
  await gitOk(["reset", "--hard", ref], repo);
}
