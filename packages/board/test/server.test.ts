import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { startBoardServer, type RunningBoard } from "../src/server.js";

const running: RunningBoard[] = [];

afterEach(async () => {
  while (running.length > 0) await running.pop()?.close();
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "agency-board-"));
  mkdirSync(join(root, ".agency", "boards"), { recursive: true });
  writeFileSync(
    join(root, ".agency", "tickets.yaml"),
    `version: 1
tickets:
  - id: feat-demo
    title: Demo ticket
    status: in_progress
    deps: []
    scope: []
    acceptance: []
    parent: null
    escalations: 0
    assignee: coder
    branch: tickets/feat-demo
    commits: []
    notes: []
    attemptId: a1
    failures: 0
    skills: []
attempts:
  - attempt_id: a1
    ticket: feat-demo
    slot: coder
    startedAt: 2026-01-01T00:00:00.000Z
    status: open
`,
  );
  writeFileSync(
    join(root, ".agency", "boards", "team.jsonl"),
    `${JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", slot: "pm", kind: "decision", text: "hello", refs: ["#1"] })}\n`,
  );
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "feat: first commit"]);
  return root;
}

async function serve(): Promise<{ base: string; root: string; staticDir: string }> {
  const root = workspace();
  const staticDir = join(root, "public");
  mkdirSync(staticDir);
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>board</title>");
  writeFileSync(join(staticDir, "app.js"), "export const ready = true;");
  const board = await startBoardServer({ repoRoot: root, stateDir: ".agency", staticDir, port: 0 });
  running.push(board);
  return { base: `http://127.0.0.1:${new URL(board.url).port}`, root, staticDir };
}

test("/api/state reports tickets, attempts, threads and the git graph", async () => {
  const { base } = await serve();
  const response = await fetch(`${base}/api/state`);
  assert.equal(response.status, 200);
  const state = (await response.json()) as {
    generatedAt: string;
    tickets: Array<{ id: string }>;
    attempts: Array<{ attempt_id: string }>;
    threads: Record<string, Array<{ text: string }>>;
    gitGraph: Array<{ subject: string }>;
  };
  assert.equal(typeof state.generatedAt, "string");
  assert.deepEqual(state.tickets.map((ticket) => ticket.id), ["feat-demo"]);
  assert.equal(state.attempts[0]?.attempt_id, "a1");
  assert.equal(state.threads.team?.[0]?.text, "hello");
  assert.equal(state.gitGraph[0]?.subject, "feat: first commit");
});

test("/api/state reads disk truth on every request", async () => {
  const { base, root } = await serve();
  writeFileSync(
    join(root, ".agency", "boards", "team.jsonl"),
    `${JSON.stringify({ ts: "2026-01-02T00:00:00.000Z", slot: "pm", kind: "decision", text: "fresh", refs: ["#2"] })}\n`,
    { flag: "a" },
  );
  const state = (await (await fetch(`${base}/api/state`)).json()) as {
    threads: Record<string, Array<{ text: string }>>;
  };
  assert.deepEqual(state.threads.team?.map((post) => post.text), ["hello", "fresh"]);
});

test("static files are served from the public directory", async () => {
  const { base } = await serve();
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await index.text(), /<title>board<\/title>/);

  const script = await fetch(`${base}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
});

test("unknown paths and API routes return 404", async () => {
  const { base } = await serve();
  assert.equal((await fetch(`${base}/missing.js`)).status, 404);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test("static serving refuses paths that escape the public directory", async () => {
  const { base, root } = await serve();
  writeFileSync(join(root, "secret.txt"), "do not serve");
  const escaped = await fetch(`${base}/..%2fsecret.txt`);
  assert.equal(escaped.status, 404);
  assert.doesNotMatch(await escaped.text(), /do not serve/);
});
