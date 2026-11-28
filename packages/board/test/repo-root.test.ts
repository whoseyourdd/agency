import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { resolveRepoRoot, startBoardServer, type RunningBoard } from "../src/server.js";

const boards: RunningBoard[] = [];

afterEach(async () => {
  while (boards.length > 0) await boards.pop()?.close();
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "agency-board-root-"));
  mkdirSync(join(root, ".agency"), { recursive: true });
  writeFileSync(
    join(root, ".agency", "tickets.yaml"),
    `version: 1
tickets:
  - id: feat-root
    title: Root ticket
    status: ready
    deps: []
    scope: []
    acceptance: []
    parent: null
    escalations: 0
    assignee: null
    branch: tickets/feat-root
    commits: []
    notes: []
attempts: []
`,
  );
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  return root;
}

test("resolves the git root when started from a nested directory", () => {
  const root = workspace();
  const nested = join(root, "packages", "board", "src");
  mkdirSync(nested, { recursive: true });

  assert.equal(resolveRepoRoot(nested), realpathSync(root));
});

test("falls back to the start directory outside a git repo", () => {
  const outside = mkdtempSync(join(tmpdir(), "agency-board-outside-"));

  assert.equal(resolveRepoRoot(outside), resolve(outside));
});

test("serves state from the repo root when --repo is absent and cwd is nested", async () => {
  const root = workspace();
  const nested = join(root, "packages", "board");
  mkdirSync(nested, { recursive: true });
  const previous = process.cwd();

  try {
    process.chdir(nested);
    const board = await startBoardServer({ staticDir: join(root, "public"), port: 0 });
    boards.push(board);

    const state = (await (await fetch(`${board.url}/api/state`)).json()) as {
      tickets: Array<{ id: string }>;
    };
    assert.deepEqual(state.tickets.map((ticket) => ticket.id), ["feat-root"]);
  } finally {
    process.chdir(previous);
  }
});
