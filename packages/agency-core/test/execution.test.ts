import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  Board,
  Scheduler,
  ScriptedExecutor,
  TicketStore,
  branchExists,
  commit,
  commitChecked,
  createTicketWorktree,
  diffNames,
  escalate,
  initRepo,
  mergeTicket,
  resumeParents,
  revParse,
  runAcceptance,
  type ClaimResult,
  type NewTicket,
  type TeamSlot,
  type Ticket,
} from "../src/index.js";

const slots: TeamSlot[] = [{ slot: "dev", provider: "p", model: "m", scope: [], skills: [] }];

interface Fixture {
  root: string;
  repo: string;
  stateDir: string;
  worktreesDir: string;
  store: TicketStore;
  scheduler: Scheduler;
  board: Board;
}

function write(root: string, file: string, content: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

async function makeFixture(
  t: TestContext,
  files: Record<string, string> = {},
): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "agency-p2-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  await initRepo(repo);
  const names = Object.keys(files);
  for (const [file, content] of Object.entries(files)) write(repo, file, content);
  if (names.length > 0) await commit(repo, "base", names);

  const stateDir = join(root, "state");
  const store = TicketStore.load(stateDir);
  return {
    root,
    repo,
    stateDir,
    worktreesDir: join(root, "wt"),
    store,
    scheduler: new Scheduler(store, slots),
    board: new Board(stateDir),
  };
}

function ready(store: TicketStore, input: NewTicket): Ticket {
  return store.create({ ...input, status: "ready" });
}

async function workOn(
  fixture: Fixture,
  claimed: ClaimResult,
  files: Record<string, string>,
): Promise<string> {
  const { repo, worktreesDir, store, scheduler } = fixture;
  const ticket = store.require(claimed.ticket.id);
  const worktree = await createTicketWorktree(store, ticket.id, { repo, worktreesDir });
  assert.equal(worktree.ok, true, worktree.finding);
  for (const [file, content] of Object.entries(files)) write(worktree.path, file, content);
  const hash = await commitChecked(worktree.path, `work ${ticket.id}`, Object.keys(files));
  const acceptance = await runAcceptance(ticket.acceptance, worktree.path, { timeoutSec: 20 });
  assert.equal(acceptance.ok, true, acceptance.finding);
  scheduler.complete(ticket.id, claimed.attempt.attempt_id, { ok: true, commits: [hash] });
  return hash;
}

test("three parallel disjoint tickets commit to three branches", async (t) => {
  const fixture = await makeFixture(t);
  const specs = [
    { id: "feat-a", file: "src/a/a.txt", scope: "src/a/**" },
    { id: "feat-b", file: "src/b/b.txt", scope: "src/b/**" },
    { id: "feat-c", file: "src/c/c.txt", scope: "src/c/**" },
  ];
  for (const spec of specs) {
    ready(fixture.store, {
      id: spec.id,
      prefix: "feat",
      title: spec.id,
      scope: [spec.scope],
      acceptance: [`test -f ${spec.file}`],
    });
  }

  const claimed = await Promise.all(specs.map((spec) => fixture.scheduler.claim(spec.id)));
  assert.equal(fixture.store.tickets.filter((ticket) => ticket.status === "in_progress").length, 3);

  const hashes: string[] = [];
  for (const [index, claim] of claimed.entries()) {
    hashes.push(await workOn(fixture, claim, { [specs[index].file]: `${specs[index].id}\n` }));
  }

  for (const [index, spec] of specs.entries()) {
    const ticket = fixture.store.require(spec.id);
    assert.equal(await branchExists(fixture.repo, ticket.branch), true);
    assert.equal(await revParse(fixture.repo, ticket.branch), hashes[index]);
    assert.deepEqual(await diffNames(fixture.repo, "integration", ticket.branch), [spec.file]);
    assert.equal(ticket.status, "review");
  }
});

test("dependent ticket builds on the merged base of its dep", async (t) => {
  const fixture = await makeFixture(t);
  const dep = ready(fixture.store, {
    prefix: "feat",
    title: "base",
    scope: ["src/base/**"],
    acceptance: ["test -f src/base/dep.txt"],
  });
  const depClaim = await fixture.scheduler.claim(dep.id);
  await workOn(fixture, depClaim, { "src/base/dep.txt": "from dep\n" });

  // Completed dep branch is not merged into integration; the child must still see it.
  fixture.store.transition(dep.id, "done");
  assert.equal(existsSync(join(fixture.repo, "src/base/dep.txt")), false);

  const child = ready(fixture.store, {
    prefix: "feat",
    title: "child",
    deps: [dep.id],
    scope: ["src/child/**"],
    acceptance: ["true"],
  });
  const worktree = await createTicketWorktree(fixture.store, child.id, {
    repo: fixture.repo,
    worktreesDir: fixture.worktreesDir,
  });
  assert.equal(worktree.ok, true, worktree.finding);
  assert.equal(existsSync(join(worktree.path, "src/base/dep.txt")), true);
  assert.equal(readFileSync(join(worktree.path, "src/base/dep.txt"), "utf8"), "from dep\n");
});

test("semantic break: integration suite failure reverts the merge and blocks the ticket", async (t) => {
  const fixture = await makeFixture(t, {
    "integration-check.cjs": [
      'const fs = require("node:fs");',
      'if (fs.existsSync("src/a/a.txt") && fs.existsSync("src/b/b.txt")) {',
      '  console.error("semantic break: parallel tickets break together");',
      "  process.exit(1);",
      "}",
    ].join("\n"),
  });
  const integrationTests = ["node integration-check.cjs"];
  const options = {
    repo: fixture.repo,
    acceptanceCmdTimeoutSec: 20,
    integrationTests,
  };

  const first = ready(fixture.store, {
    prefix: "feat",
    title: "a",
    scope: ["src/a/**"],
    acceptance: ["test -f src/a/a.txt"],
  });
  const firstClaim = await fixture.scheduler.claim(first.id);
  await workOn(fixture, firstClaim, { "src/a/a.txt": "a\n" });
  const mergedFirst = await mergeTicket(fixture.store, first.id, options);
  assert.equal(mergedFirst.ok, true, mergedFirst.finding);
  assert.equal(fixture.store.get(first.id)?.status, "done");

  const second = ready(fixture.store, {
    prefix: "feat",
    title: "b",
    scope: ["src/b/**"],
    acceptance: ["test -f src/b/b.txt"],
  });
  const secondClaim = await fixture.scheduler.claim(second.id);
  await workOn(fixture, secondClaim, { "src/b/b.txt": "b\n" });
  const mergedSecond = await mergeTicket(fixture.store, second.id, options);

  assert.equal(mergedSecond.ok, false);
  assert.equal(fixture.store.get(second.id)?.status, "blocked");
  assert.equal(existsSync(join(fixture.repo, "src/b/b.txt")), false);
  assert.match(mergedSecond.finding ?? "", /integration suite failed/);
  assert.match(mergedSecond.failure?.output ?? "", /semantic break/);
  assert.equal(mergedSecond.failure?.command, "node integration-check.cjs");
  assert.equal(await branchExists(fixture.repo, second.branch), true);
});

test("mid-flight escalation files a FIX with parent and re-enters the original when done", async (t) => {
  const fixture = await makeFixture(t);
  const original = ready(fixture.store, {
    prefix: "feat",
    title: "login",
    scope: ["src/auth/**"],
    acceptance: ["true"],
  });
  const claimed = await fixture.scheduler.claim(original.id);
  const scripted = new ScriptedExecutor("escalate");
  const result = await scripted.run(original, claimed.attempt, fixture.worktreesDir, {
    stateDir: fixture.stateDir,
    acceptanceCmdTimeoutSec: 20,
  });
  assert.equal(result.ok, false);
  const outcome = escalate(fixture.scheduler, fixture.board, {
    ticketId: original.id,
    attemptId: claimed.attempt.attempt_id,
    finding: result.finding ?? "missing prerequisite",
  });

  assert.equal(outcome.fix.parent, original.id);
  assert.equal(fixture.store.get(original.id)?.status, "blocked");
  assert.equal(fixture.store.get(original.id)?.escalations, 1);
  const posts = fixture.board.read(original.id);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].refs, [outcome.fix.id, original.id]);
  assert.match(posts[0].text, /missing prerequisite/);

  const promoted = fixture.scheduler.promote();
  assert.ok(promoted.promoted.includes(outcome.fix.id));
  const fixClaim = await fixture.scheduler.claim(outcome.fix.id);
  fixture.scheduler.complete(outcome.fix.id, fixClaim.attempt.attempt_id, {
    ok: true,
    commits: ["fix-commit"],
  });
  fixture.store.transition(outcome.fix.id, "done");

  const unblocked = resumeParents(fixture.scheduler);
  assert.ok(unblocked.includes(original.id));
  assert.equal(fixture.store.get(original.id)?.status, "ready");
});

test("out-of-scope hunk rejects the merge and blocks the ticket", async (t) => {
  const fixture = await makeFixture(t);
  const ticket = ready(fixture.store, {
    prefix: "feat",
    title: "sneaky",
    scope: ["src/a/**"],
    acceptance: ["true"],
  });
  const claimed = await fixture.scheduler.claim(ticket.id);
  await workOn(fixture, claimed, { "src/b/evil.txt": "outside\n" });

  const result = await mergeTicket(fixture.store, ticket.id, {
    repo: fixture.repo,
    acceptanceCmdTimeoutSec: 20,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.scopeViolations, ["src/b/evil.txt"]);
  assert.equal(fixture.store.get(ticket.id)?.status, "blocked");
  assert.equal(existsSync(join(fixture.repo, "src/b/evil.txt")), false);
  assert.match(result.finding ?? "", /out-of-scope/);
});

test("secret-looking commit content is rejected with the pattern name", async (t) => {
  const fixture = await makeFixture(t);
  write(fixture.repo, ".env", "API_KEY=abcdefghijklmnopqrstuvwxyz\n");
  write(fixture.repo, "src/leak.txt", 'const token = "ghp_0123456789abcdefghijABCDEFGHIJ";\n');

  await assert.rejects(commitChecked(fixture.repo, "bad env", [".env"]), /env-file/);
  await assert.rejects(
    commitChecked(fixture.repo, "bad token", ["src/leak.txt"]),
    /github-token/,
  );
});

test("acceptance command timeout kills a hung command", async (t) => {
  const fixture = await makeFixture(t);
  const started = Date.now();
  const result = await runAcceptance(["sleep 5"], fixture.repo, { timeoutSec: 0.2 });

  assert.equal(result.ok, false);
  assert.equal(result.failed?.timedOut, true);
  assert.ok(Date.now() - started < 3_000, "hung command must be killed promptly");
});

test("board enforces the 2000-char cap, scrubs secrets, and appends", async (t) => {
  const fixture = await makeFixture(t);
  assert.throws(
    () =>
      fixture.board.post("feat-board", {
        slot: "dev",
        kind: "finding",
        text: "x".repeat(2001),
        refs: ["feat-board"],
      }),
    /2000/,
  );

  const posted = fixture.board.post("feat-board", {
    slot: "dev",
    kind: "finding",
    text: "leaked ghp_0123456789abcdefghijABCDEFGHIJ",
    refs: ["feat-board"],
  });
  assert.doesNotMatch(posted.text, /ghp_/);
  assert.match(posted.text, /\[REDACTED:github-token\]/);

  fixture.board.post("team", {
    slot: "dev",
    kind: "decision",
    text: "ship it",
    refs: ["feat-board"],
  });
  assert.equal(fixture.board.read("feat-board").length, 1);
  assert.equal(fixture.board.read("team").length, 1);
  assert.deepEqual(fixture.board.threads().sort(), ["feat-board", "team"]);
});
