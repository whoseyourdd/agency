import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  Scheduler,
  TicketStore,
  branchExists,
  commitChecked,
  createTicketWorktree,
  git,
  initRepo,
  mergeTicket,
  revParse,
  squashSprintMessage,
  ticketSquashMessage,
  type MergeResult,
  type NewTicket,
  type TeamSlot,
  type Ticket,
} from "../src/index.js";

const slots: TeamSlot[] = [{ slot: "dev", provider: "p", model: "m", scope: [], skills: [] }];

interface Fixture {
  repo: string;
  stateDir: string;
  worktreesDir: string;
  store: TicketStore;
  scheduler: Scheduler;
}

function write(root: string, file: string, content: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

async function makeFixture(t: TestContext): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "agency-merge-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  await initRepo(repo);
  const stateDir = join(root, "state");
  const store = TicketStore.load(stateDir);
  return {
    repo,
    stateDir,
    worktreesDir: join(root, "wt"),
    store,
    scheduler: new Scheduler(store, slots),
  };
}

interface LandSpec {
  prefix: NewTicket["prefix"];
  title: string;
  scope: string[];
  acceptance: string[];
  files: Record<string, string>;
}

async function land(fixture: Fixture, spec: LandSpec): Promise<{ ticket: Ticket; result: MergeResult }> {
  const ticket = fixture.store.create({
    prefix: spec.prefix,
    title: spec.title,
    status: "ready",
    scope: spec.scope,
    acceptance: spec.acceptance,
  });
  const claim = await fixture.scheduler.claim(ticket.id);
  const worktree = await createTicketWorktree(fixture.store, ticket.id, {
    repo: fixture.repo,
    worktreesDir: fixture.worktreesDir,
  });
  assert.equal(worktree.ok, true, worktree.finding);
  for (const [file, content] of Object.entries(spec.files)) write(worktree.path, file, content);
  const hash = await commitChecked(worktree.path, `work ${ticket.id}`, Object.keys(spec.files));
  fixture.scheduler.complete(ticket.id, claim.attempt.attempt_id, { ok: true, commits: [hash] });
  const result = await mergeTicket(fixture.store, ticket.id, {
    repo: fixture.repo,
    acceptanceCmdTimeoutSec: 20,
    worktreesDir: fixture.worktreesDir,
    integrationTests: [],
  });
  return { ticket, result };
}

async function subjects(repo: string): Promise<string[]> {
  const result = await git(["log", "--format=%s", "integration"], repo);
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim().split("\n").filter((line) => line.length > 0);
}

async function commitCount(repo: string): Promise<number> {
  const result = await git(["rev-list", "--count", "integration"], repo);
  assert.equal(result.code, 0, result.stderr);
  return Number(result.stdout.trim());
}

async function mergeCount(repo: string): Promise<number> {
  const result = await git(["rev-list", "--merges", "--count", "integration"], repo);
  assert.equal(result.code, 0, result.stderr);
  return Number(result.stdout.trim());
}

test("ticket squash-merge lands exactly one commit with the ticket subject and no merge bubble", async (t) => {
  const fixture = await makeFixture(t);
  const before = await revParse(fixture.repo, "integration");
  const beforeCount = await commitCount(fixture.repo);

  const { ticket, result } = await land(fixture, {
    prefix: "feat",
    title: "add widget",
    scope: ["src/a/**"],
    acceptance: ["test -f src/a/a.txt"],
    files: { "src/a/a.txt": "a\n" },
  });

  assert.equal(result.ok, true, result.finding);
  const after = await revParse(fixture.repo, "integration");
  assert.notEqual(after, before);
  assert.equal(await commitCount(fixture.repo), beforeCount + 1);

  const log = await subjects(fixture.repo);
  assert.equal(log[0], `feat: add widget (${ticket.id})`);
  assert.equal(
    await mergeCount(fixture.repo),
    0,
    "squash merge must not create a merge commit",
  );
  const parents = await git(["rev-list", "--parents", "-n", "1", "integration"], fixture.repo);
  assert.equal(parents.stdout.trim().split(" ").length, 2, "new commit has one parent");
  assert.equal(result.commit, after);
});

test("out-of-scope diff is refused before staging and nothing is committed", async (t) => {
  const fixture = await makeFixture(t);
  const before = await revParse(fixture.repo, "integration");
  const beforeCount = await commitCount(fixture.repo);

  const { ticket, result } = await land(fixture, {
    prefix: "feat",
    title: "sneaky",
    scope: ["src/a/**"],
    acceptance: ["true"],
    files: { "src/b/evil.txt": "outside\n" },
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.scopeViolations, ["src/b/evil.txt"]);
  assert.match(result.finding ?? "", /out-of-scope/);
  assert.equal(fixture.store.require(ticket.id).status, "blocked");
  assert.equal(await revParse(fixture.repo, "integration"), before);
  assert.equal(await commitCount(fixture.repo), beforeCount);
  assert.equal(existsSync(join(fixture.repo, "src/b/evil.txt")), false);
});

test("failing ticket acceptance blocks with a finding and leaves integration untouched", async (t) => {
  const fixture = await makeFixture(t);
  const before = await revParse(fixture.repo, "integration");
  const beforeCount = await commitCount(fixture.repo);

  const { ticket, result } = await land(fixture, {
    prefix: "fix",
    title: "broken gate",
    scope: ["src/a/**"],
    acceptance: ["test -f src/a/missing.txt"],
    files: { "src/a/a.txt": "a\n" },
  });

  assert.equal(result.ok, false);
  assert.match(result.finding ?? "", /ticket acceptance failed/);
  assert.equal(fixture.store.require(ticket.id).status, "blocked");
  assert.equal(await revParse(fixture.repo, "integration"), before);
  assert.equal(await commitCount(fixture.repo), beforeCount);
  assert.equal(existsSync(join(fixture.repo, "src/a/a.txt")), false);
  assert.equal(await branchExists(fixture.repo, ticket.branch), true, "branch kept for retry");
});

test("two consecutive squash merges produce two linear commits", async (t) => {
  const fixture = await makeFixture(t);
  const beforeCount = await commitCount(fixture.repo);

  const first = await land(fixture, {
    prefix: "feat",
    title: "one",
    scope: ["src/one/**"],
    acceptance: ["test -f src/one/one.txt"],
    files: { "src/one/one.txt": "one\n" },
  });
  assert.equal(first.result.ok, true, first.result.finding);
  const second = await land(fixture, {
    prefix: "feat",
    title: "two",
    scope: ["src/two/**"],
    acceptance: ["test -f src/two/two.txt"],
    files: { "src/two/two.txt": "two\n" },
  });
  assert.equal(second.result.ok, true, second.result.finding);

  assert.equal(await commitCount(fixture.repo), beforeCount + 2);
  assert.equal(await mergeCount(fixture.repo), 0);
  const log = await subjects(fixture.repo);
  assert.deepEqual(log.slice(0, 2), [
    `feat: two (${second.ticket.id})`,
    `feat: one (${first.ticket.id})`,
  ]);
  const parent = await git(["rev-parse", `${second.result.commit}^`], fixture.repo);
  assert.equal(parent.stdout.trim(), first.result.commit);
});

test("squash subjects keep the ticket prefix and sprint subject matches the charter", () => {
  const ticket = {
    id: "chore-squash-policy",
    title: "Squash merge policy",
  } as Ticket;
  assert.equal(ticketSquashMessage(ticket), "chore: Squash merge policy (chore-squash-policy)");
  assert.equal(
    squashSprintMessage(3, "harden merge gate", 7),
    "feat: sprint 3 — harden merge gate (7 tickets)",
  );
});
