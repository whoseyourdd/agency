import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EscalationCapError,
  GuardTrippedError,
  InvalidTransitionError,
  Scheduler,
  ScriptedExecutor,
  StaleAttemptError,
  TicketStore,
  type NewTicket,
  type TeamSlot,
  type Ticket,
} from "../src/index.js";

const generalSlots: TeamSlot[] = [
  { slot: "backend#1", provider: "opencode-go", model: "cheap-fast", scope: [], skills: ["db-migrations"] },
  { slot: "integrator", provider: "opencode-go", model: "cheap-fast", scope: [], skills: ["merge-resolution"] },
];

function newStore(t: TestContext): TicketStore {
  const dir = mkdtempSync(join(tmpdir(), "agency-core-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return TicketStore.load(dir);
}

function ready(store: TicketStore, input: NewTicket): Ticket {
  const ticket = store.create(input);
  store.transition(ticket.id, "ready");
  return ticket;
}

function markDone(store: TicketStore, id: string): void {
  store.transition(id, "in_progress");
  store.transition(id, "review");
  store.transition(id, "done");
}

function executor(): ScriptedExecutor {
  return new ScriptedExecutor("succeed");
}

test("12-ticket DAG becomes ready in three topological waves", (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  const levels: string[][] = [[], [], []];

  for (let level = 0; level < 3; level++) {
    for (let index = 0; index < 4; index++) {
      const deps = level === 0 ? [] : [...levels[level - 1]];
      const ticket = store.create({
        prefix: "feat",
        title: `level ${level + 1} ticket ${index + 1}`,
        deps,
      });
      levels[level].push(ticket.id);
    }
  }
  assert.equal(store.tickets.length, 12);
  assert.equal(store.tickets.filter((ticket) => ticket.status === "ready").length, 0);

  const wave1 = scheduler.promote().promoted;
  assert.deepEqual(new Set(wave1), new Set(levels[0]));
  assert.deepEqual(scheduler.promote().promoted, []);

  levels[0].forEach((id) => markDone(store, id));
  const wave2 = scheduler.promote().promoted;
  assert.deepEqual(new Set(wave2), new Set(levels[1]));
  assert.deepEqual(scheduler.promote().promoted, []);

  levels[1].forEach((id) => markDone(store, id));
  const wave3 = scheduler.promote().promoted;
  assert.deepEqual(new Set(wave3), new Set(levels[2]));
  assert.deepEqual(scheduler.promote().promoted, []);
});

test("scope overlap blocks a claim; disjoint scopes claim in parallel", async (t) => {
  const store = newStore(t);
  const slots: TeamSlot[] = [
    { slot: "core", provider: "p", model: "m", scope: ["src/core/**"], skills: [] },
    { slot: "ui", provider: "p", model: "m", scope: ["src/ui/**"], skills: [] },
  ];
  const scheduler = new Scheduler(store, slots);
  const first = ready(store, { prefix: "feat", title: "core 1", scope: ["src/core/**"] });
  const overlapping = ready(store, { prefix: "feat", title: "core 2", scope: ["src/core/utils/**"] });
  const disjoint = ready(store, { prefix: "feat", title: "ui", scope: ["src/ui/**"] });

  const claimed = await scheduler.claim(first.id);
  assert.equal(claimed.ticket.assignee, "core");
  await assert.rejects(scheduler.claim(overlapping.id, "core"), /overlaps in-progress/);
  await assert.rejects(scheduler.claim(overlapping.id, "ui"), /scope does not cover/);

  const parallel = await scheduler.claim(disjoint.id);
  assert.equal(parallel.ticket.assignee, "ui");
  assert.equal(store.tickets.filter((ticket) => ticket.status === "in_progress").length, 2);
});

test("slot pick prefers skill match over an idle generalist", async (t) => {
  const store = newStore(t);
  const slots: TeamSlot[] = [
    { slot: "general", provider: "p", model: "m", scope: [], skills: [] },
    { slot: "db", provider: "p", model: "m", scope: [], skills: ["db-migrations"] },
  ];
  const scheduler = new Scheduler(store, slots);
  const ticket = ready(store, {
    prefix: "chore",
    title: "migrate",
    scope: ["db/**"],
    skills: ["db-migrations"],
  });
  const claimed = await scheduler.claim(ticket.id);
  assert.equal(claimed.ticket.assignee, "db");
});

test("claim race: exactly one winner; stale/revoked attempt writes are rejected", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  const ticket = ready(store, { prefix: "fix", title: "race", scope: ["src/a/**"] });

  const results = await Promise.allSettled([scheduler.claim(ticket.id), scheduler.claim(ticket.id)]);
  const winners = results.filter((result) => result.status === "fulfilled");
  const losers = results.filter((result) => result.status === "rejected");
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(store.openAttempts().length, 1);

  const won = (winners[0] as PromiseFulfilledResult<{ attempt: { attempt_id: string } }>).value;
  assert.equal(store.get(ticket.id)?.attemptId, won.attempt.attempt_id);

  // Reassignment revokes the first attempt; its late writes can no longer land.
  const reassigned = await scheduler.reassign(ticket.id, "integrator");
  assert.notEqual(reassigned.attempt.attempt_id, won.attempt.attempt_id);
  assert.equal(store.findAttempt(won.attempt.attempt_id)?.status, "revoked");
  assert.throws(
    () => scheduler.complete(ticket.id, won.attempt.attempt_id, { ok: true, commits: ["late"] }),
    StaleAttemptError,
  );
  assert.throws(
    () => scheduler.complete(ticket.id, "00000000-0000-0000-0000-000000000000", { ok: true, commits: ["late"] }),
    StaleAttemptError,
  );
});

test("restart reconciliation blocks a done ticket with a missing branch and refreshes in-flight attempts", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  const merged = ready(store, { prefix: "feat", title: "merged", scope: ["src/a/**"] });
  markDone(store, merged.id);
  const inFlight = ready(store, { prefix: "feat", title: "flying", scope: ["src/b/**"] });
  const claimed = await scheduler.claim(inFlight.id);
  const staleAttempt = claimed.attempt.attempt_id;

  const result = scheduler.reconcile({
    branchExists: (branch) => branch !== merged.branch,
  });

  assert.deepEqual(result.blocked, [merged.id]);
  assert.deepEqual(result.reentered, [inFlight.id]);
  assert.equal(store.get(merged.id)?.status, "blocked");
  assert.match(store.get(merged.id)?.notes.join(" ") ?? "", /branch .* is missing/);
  assert.equal(store.get(inFlight.id)?.status, "in_progress");
  assert.notEqual(store.get(inFlight.id)?.attemptId, staleAttempt);
  assert.equal(store.findAttempt(staleAttempt)?.status, "revoked");

  // Persisted state round-trips, including the fresh attempt.
  const reloaded = TicketStore.load(store.stateDir);
  assert.equal(reloaded.get(inFlight.id)?.attemptId, store.get(inFlight.id)?.attemptId);
  assert.equal(reloaded.attempts.length, store.attempts.length);
});

test("escalation files one FIX ticket, blocks the original, and rejects the second escalation", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  const original = ready(store, { prefix: "feat", title: "login", scope: ["src/auth/**"] });
  const claimed = await scheduler.claim(original.id);

  const scripted = new ScriptedExecutor("escalate");
  const result = await scripted.run(
    original,
    claimed.attempt,
    "/tmp/worktree",
    { stateDir: store.stateDir, acceptanceCmdTimeoutSec: 300 },
  );
  assert.equal(result.ok, false);

  const { fix } = scheduler.escalate(original.id, claimed.attempt.attempt_id, result.finding ?? "");
  assert.equal(fix.id, "fix-missing-prerequisite-scripted-escalation");
  assert.equal(fix.parent, original.id);
  assert.equal(fix.status, "pending");
  assert.equal(store.get(original.id)?.status, "blocked");
  assert.equal(store.get(original.id)?.escalations, 1);
  assert.match(store.get(original.id)?.notes.join(" ") ?? "", /fix-missing-prerequisite-scripted-escalation/);

  // The parent FIX completes; the original re-enters the queue.
  scheduler.promote();
  markDone(store, fix.id);
  const reopened = scheduler.promote();
  assert.deepEqual(reopened.unblocked, [original.id]);
  assert.equal(store.get(original.id)?.status, "ready");

  // A second escalation is refused and the ticket stays blocked for a human.
  const again = await scheduler.claim(original.id);
  assert.throws(
    () => scheduler.escalate(original.id, again.attempt.attempt_id, "still missing"),
    EscalationCapError,
  );
  assert.equal(store.get(original.id)?.status, "blocked");
  assert.equal(store.get(original.id)?.escalations, 1);
  assert.equal(store.tickets.filter((ticket) => ticket.id.startsWith("fix-")).length, 1);
  assert.equal(scheduler.promote().unblocked.includes(original.id), false);
  assert.equal(store.get(original.id)?.status, "blocked");
});

test("poison-pill: repeated failures block the ticket permanently", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots, { guards: { attemptRetries: 2 } });
  const ticket = ready(store, { prefix: "chore", title: "flaky", scope: ["scripts/**"] });
  const scripted = new ScriptedExecutor(["fail-criteria", "fail-criteria", "succeed"]);

  let claimed = await scheduler.claim(ticket.id);
  let result = await scripted.run(ticket, claimed.attempt, "/tmp/wt", {
    stateDir: store.stateDir,
    acceptanceCmdTimeoutSec: 300,
  });
  scheduler.complete(ticket.id, claimed.attempt.attempt_id, result);
  assert.equal(store.get(ticket.id)?.status, "ready");
  assert.equal(store.get(ticket.id)?.failures, 1);

  claimed = await scheduler.claim(ticket.id);
  result = await scripted.run(ticket, claimed.attempt, "/tmp/wt", {
    stateDir: store.stateDir,
    acceptanceCmdTimeoutSec: 300,
  });
  scheduler.complete(ticket.id, claimed.attempt.attempt_id, result);

  const blocked = store.get(ticket.id);
  assert.equal(blocked?.status, "blocked");
  assert.equal(blocked?.failures, 2);
  assert.match(blocked?.notes.join(" ") ?? "", /poison-pill/);
  scheduler.promote();
  assert.equal(store.get(ticket.id)?.status, "blocked");
});

test("readyByWeight orders by weight desc then id; deps still gate promotion", (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  const dep = ready(store, { id: "feat-dep", prefix: "feat", title: "dep" });
  const low = ready(store, { id: "feat-low", prefix: "feat", title: "low" });
  const midZ = ready(store, { id: "feat-z", prefix: "feat", title: "mid z" });
  const midB = ready(store, { id: "feat-b", prefix: "feat", title: "mid b" });
  const high = ready(store, { id: "feat-high", prefix: "feat", title: "high" });
  const heavyBlocked = store.create({
    id: "feat-heavy",
    prefix: "feat",
    title: "heavy",
    deps: [dep.id],
  });
  for (const [ticket, weight] of [
    [low, 0],
    [midZ, 2],
    [midB, 2],
    [high, 5],
    [heavyBlocked, 9],
  ] as const) {
    store.updateTicket(ticket.id, { weight }, { audit: false });
  }

  assert.deepEqual(
    scheduler.readyByWeight().map((ticket) => ticket.id),
    ["feat-high", "feat-b", "feat-z", "feat-dep", "feat-low"],
  );
  // Weight never promotes a ticket ahead of its deps.
  assert.deepEqual(scheduler.promote().promoted, []);
  assert.equal(store.get("feat-heavy")?.status, "pending");

  markDone(store, dep.id);
  assert.deepEqual(scheduler.promote().promoted, ["feat-heavy"]);
  assert.deepEqual(
    scheduler.readyByWeight().map((ticket) => ticket.id),
    ["feat-heavy", "feat-high", "feat-b", "feat-z", "feat-low"],
  );
});

test("maxOpenAttempts caps dispatch and records a guard-trip", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots, { guards: { maxOpenAttempts: 1 } });
  const first = ready(store, { prefix: "feat", title: "one", scope: ["src/a/**"] });
  const second = ready(store, { prefix: "feat", title: "two", scope: ["src/b/**"] });

  await scheduler.claim(first.id);
  await assert.rejects(scheduler.claim(second.id), GuardTrippedError);
  assert.equal(store.get(second.id)?.status, "ready");
  assert.ok(store.audit.events().some((event) => event.type === "guard-trip"));
});

test("every store/scheduler mutation appends exactly one audit event", async (t) => {
  const store = newStore(t);
  const scheduler = new Scheduler(store, generalSlots);
  assert.equal(store.audit.events().length, 0);

  const ticket = store.create({ prefix: "feat", title: "audited", scope: ["src/a/**"] });
  store.transition(ticket.id, "ready");
  const claimed = await scheduler.claim(ticket.id);
  const scripted = executor();
  const result = await scripted.run(ticket, claimed.attempt, "/tmp/wt", {
    stateDir: store.stateDir,
    acceptanceCmdTimeoutSec: 300,
  });
  scheduler.complete(ticket.id, claimed.attempt.attempt_id, result);

  const events = store.audit.events();
  assert.equal(events.length, 4);
  assert.ok(events.every((event) => Boolean(event.ts) && Boolean(event.type)));
  assert.deepEqual(
    events.map((event) => event.type),
    ["update", "update", "claim", "update"],
  );
  assert.equal(events.filter((event) => event.attempt_id).length, 2);
  assert.equal(store.get(ticket.id)?.status, "review");
});

test("store rejects illegal lifecycle transitions", (t) => {
  const store = newStore(t);
  const ticket = store.create({ prefix: "feat", title: "bad transition" });
  assert.throws(() => store.transition(ticket.id, "done"), InvalidTransitionError);
  store.transition(ticket.id, "ready");
  markDone(store, ticket.id);
  assert.throws(() => store.transition(ticket.id, "in_progress"), InvalidTransitionError);
  assert.equal(store.get(ticket.id)?.status, "done");
});
