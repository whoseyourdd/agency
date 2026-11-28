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
  initRepo,
  mergeTicket,
  revParse,
  type TeamSlot,
} from "../src/index.js";

const slots: TeamSlot[] = [{ slot: "dev", provider: "p", model: "m", scope: [], skills: [] }];

interface Fixture {
  root: string;
  repo: string;
  stateDir: string;
  store: TicketStore;
  scheduler: Scheduler;
}

function write(root: string, file: string, content: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

async function makeFixture(t: TestContext): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "agency-worktrees-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  await initRepo(repo);
  const stateDir = join(root, "state");
  const store = TicketStore.load(stateDir);
  return { root, repo, stateDir, store, scheduler: new Scheduler(store, slots) };
}

test("worktree is created under stateDir from integration HEAD and removed at merge", async (t) => {
  const fixture = await makeFixture(t);
  const ticket = fixture.store.create({
    id: "feat-worktree",
    prefix: "feat",
    title: "worktree",
    status: "ready",
    scope: ["src/**"],
    acceptance: ["test -f src/wt.txt"],
  });
  const claim = await fixture.scheduler.claim(ticket.id);
  const integrationHead = await revParse(fixture.repo, "integration");

  const worktree = await createTicketWorktree(fixture.store, ticket.id, { repo: fixture.repo });
  assert.equal(worktree.ok, true, worktree.finding);
  assert.equal(worktree.path, join(fixture.stateDir, "worktrees", ticket.id));
  assert.equal(await revParse(worktree.path, "HEAD"), integrationHead);
  assert.equal(await branchExists(fixture.repo, ticket.branch), true);

  write(worktree.path, "src/wt.txt", "worktree\n");
  const hash = await commitChecked(worktree.path, "worktree file", ["src/wt.txt"]);
  fixture.scheduler.complete(ticket.id, claim.attempt.attempt_id, { ok: true, commits: [hash] });

  const merged = await mergeTicket(fixture.store, ticket.id, {
    repo: fixture.repo,
    acceptanceCmdTimeoutSec: 20,
    integrationTests: [],
  });
  assert.equal(merged.ok, true, merged.finding);
  assert.equal(fixture.store.require(ticket.id).status, "done");
  assert.equal(existsSync(worktree.path), false, "worktree removed after merge");
  assert.equal(await branchExists(fixture.repo, ticket.branch), true, "branch kept for history");
});

test("re-claim reuses an existing ticket worktree and keeps its commits", async (t) => {
  const fixture = await makeFixture(t);
  const ticket = fixture.store.create({
    id: "feat-reuse",
    prefix: "feat",
    title: "reuse",
    status: "ready",
    scope: ["src/**"],
    acceptance: ["true"],
  });

  const first = await createTicketWorktree(fixture.store, ticket.id, { repo: fixture.repo });
  assert.equal(first.ok, true, first.finding);
  write(first.path, "src/keep.txt", "keep\n");
  const hash = await commitChecked(first.path, "keep", ["src/keep.txt"]);

  const again = await createTicketWorktree(fixture.store, ticket.id, { repo: fixture.repo });
  assert.equal(again.ok, true, again.finding);
  assert.equal(again.reused, true);
  assert.equal(again.path, first.path);
  assert.equal(await revParse(first.path, "HEAD"), hash);
  assert.equal(existsSync(join(first.path, "src/keep.txt")), true);
});

test("concurrent merges of two tickets both succeed and stay serialized", async (t) => {
  const fixture = await makeFixture(t);
  const specs = [
    { id: "feat-a", file: "src/a/a.txt" },
    { id: "feat-b", file: "src/b/b.txt" },
  ];
  const worktrees: string[] = [];

  for (const spec of specs) {
    const ticket = fixture.store.create({
      id: spec.id,
      prefix: "feat",
      title: spec.id,
      status: "ready",
      scope: [`src/${spec.id.slice(-1)}/**`],
      acceptance: [`test -f ${spec.file}`],
    });
    const claim = await fixture.scheduler.claim(ticket.id);
    const worktree = await createTicketWorktree(fixture.store, ticket.id, { repo: fixture.repo });
    assert.equal(worktree.ok, true, worktree.finding);
    write(worktree.path, spec.file, `${spec.id}\n`);
    const hash = await commitChecked(worktree.path, spec.id, [spec.file]);
    fixture.scheduler.complete(ticket.id, claim.attempt.attempt_id, { ok: true, commits: [hash] });
    worktrees.push(worktree.path);
  }

  const options = { repo: fixture.repo, acceptanceCmdTimeoutSec: 20, integrationTests: [] };
  const results = await Promise.all(specs.map((spec) => mergeTicket(fixture.store, spec.id, options)));

  for (const [index, result] of results.entries()) {
    assert.equal(result.ok, true, result.finding);
    assert.equal(fixture.store.require(specs[index].id).status, "done");
    assert.equal(existsSync(join(fixture.repo, specs[index].file)), true);
    assert.equal(existsSync(worktrees[index]), false);
  }
});

test("git args guard: non-string arg becomes a precise finding, not a host validation error", async (t) => {
  const fixture = await makeFixture(t);
  const dep = fixture.store.create({
    id: "feat-dep-nobranch",
    prefix: "feat",
    title: "dep without branch",
    status: "done",
    scope: ["src/**"],
    acceptance: ["true"],
  });
  fixture.store.updateTicket(dep.id, { branch: undefined as unknown as string });
  const ticket = fixture.store.create({
    id: "feat-child-nobranch",
    prefix: "feat",
    title: "child of branchless dep",
    status: "ready",
    scope: ["src/**"],
    acceptance: ["true"],
    deps: [dep.id],
  });
  await fixture.scheduler.claim(ticket.id);
  const worktree = await createTicketWorktree(fixture.store, ticket.id, { repo: fixture.repo });
  assert.equal(worktree.ok, false);
  assert.match(worktree.finding ?? "", /no branch recorded/);
});
