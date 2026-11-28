import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import {
  autoInitGranted,
  gitHasBranch,
  gitHasCommits,
  gitIsRepo,
  initGitWorkspace,
  parseGhAuthStatus,
  preFlight,
} from "../src/preflight.js";

const run = promisify(execFile);

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "agency-preflight-"));
}

test("preflight: empty non-repo workspace blocks with git init remedy", async () => {
  const dir = tmp();
  const result = await preFlight(dir, "integration");
  assert.equal(result.isRepo, false);
  assert.ok(result.blockers.some((b) => b.includes("not a git repository")));
});

test("preflight: repo without commits blocks on initial commit", async () => {
  const dir = tmp();
  await run("git", ["init"], { cwd: dir });
  const result = await preFlight(dir, "integration");
  assert.equal(result.isRepo, true);
  assert.equal(result.hasCommits, false);
  assert.ok(result.blockers.some((b) => b.includes("no commits yet")));
});

test("preflight: repo with commits but missing integration branch blocks on branch", async () => {
  const dir = tmp();
  await run("git", ["init"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "a");
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["commit", "-m", "init"], { cwd: dir });
  const result = await preFlight(dir, "integration");
  assert.equal(result.hasCommits, true);
  assert.equal(result.hasIntegrationBranch, false);
  assert.ok(result.blockers.some((b) => b.includes('"integration" does not exist')));
});

test("initGitWorkspace: initializes repo with integration branch as initial branch", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "readme.md"), "# demo");
  await initGitWorkspace(dir, "integration");
  assert.equal(await gitIsRepo(dir), true);
  assert.equal(await gitHasCommits(dir), true);
  assert.equal(await gitHasBranch(dir, "integration"), true);
  // idempotent: second run changes nothing and adds no blocker
  await initGitWorkspace(dir, "integration");
  const result = await preFlight(dir, "integration");
  assert.ok(!result.blockers.some((b) => b.toLowerCase().includes("git")));
});

test("initGitWorkspace: creates missing integration branch from HEAD", async () => {
  const dir = tmp();
  await run("git", ["init", "-b", "main"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "a");
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["commit", "-m", "init"], { cwd: dir });
  mkdirSync(join(dir, "nested"), { recursive: true });
  await initGitWorkspace(join(dir, "nested"), "integration");
  assert.equal(await gitHasBranch(dir, "integration"), true);
});

test("parseGhAuthStatus: reads account from gh output, empty text means not logged in", () => {
  const ok = parseGhAuthStatus("github.com\n  ✓ Logged in to github.com account whoseyourdd (key)");
  assert.equal(ok.loggedIn, true);
  assert.equal(ok.account, "whoseyourdd");
  assert.equal(parseGhAuthStatus("error: not logged in").loggedIn, false);
  assert.equal(parseGhAuthStatus("").loggedIn, false);
});

test("autoInitGranted: non-empty charter value grants, missing/empty value does not", () => {
  const dir = tmp();
  assert.equal(autoInitGranted(dir), false, "no charter");
  mkdirSync(join(dir, ".agency"));
  const charter = join(dir, ".agency", "agency.yaml");
  writeFileSync(charter, "name: demo\n");
  assert.equal(autoInitGranted(dir), false, "key absent");
  writeFileSync(charter, "autoInit:\n");
  assert.equal(autoInitGranted(dir), false, "empty value");
  writeFileSync(charter, "autoInit: >-\n  Granted once by the human.\n");
  assert.equal(autoInitGranted(dir), true, "folded text");
  writeFileSync(charter, "autoInit:\n  git: granted\n");
  assert.equal(autoInitGranted(dir), true, "mapping value");
});

test("preflight: git blockers are listed apart from the GitHub login blocker", async () => {
  const dir = tmp();
  const anonymous = async () => ({ loggedIn: false });
  const result = await preFlight(dir, "integration", anonymous);
  assert.equal(result.gitBlockers.length, 1);
  assert.ok(result.gitBlockers[0].includes("not a git repository"));
  assert.ok(result.blockers.some((b) => b.startsWith("GitHub: not logged in")));
  assert.ok(!result.gitBlockers.some((b) => b.startsWith("GitHub:")));

  writeFileSync(join(dir, "readme.md"), "# demo");
  await initGitWorkspace(dir, "integration");
  const after = await preFlight(dir, "integration", anonymous);
  assert.deepEqual(after.gitBlockers, []);
  assert.ok(after.blockers.some((b) => b.startsWith("GitHub: not logged in")));
});
