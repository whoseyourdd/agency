import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  AgencyError,
  Scheduler,
  TicketStore,
  archiveRun,
  type Attempt,
  type StoreFile,
  type TeamSlot,
} from "../src/index.js";

const slots: TeamSlot[] = [
  { slot: "backend#1", provider: "opencode-go", model: "cheap-fast", scope: [], skills: [] },
];

function newStore(t: TestContext): TicketStore {
  const dir = mkdtempSync(join(tmpdir(), "agency-core-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return TicketStore.load(dir);
}

function markDone(store: TicketStore, id: string): void {
  store.transition(id, "ready");
  store.transition(id, "in_progress");
  store.transition(id, "review");
  store.transition(id, "done");
}

function finishedAttempt(ticket: string): Attempt {
  return {
    attempt_id: `attempt-${ticket}`,
    ticket,
    slot: "backend#1",
    startedAt: new Date().toISOString(),
    status: "done",
  };
}

test("archiveRun snapshots every ticket and attempt, then empties the store", (t) => {
  const store = newStore(t);
  const first = store.create({ id: "feat-one", title: "One" });
  markDone(store, first.id);
  const second = store.create({ id: "fix-two", title: "Two" });
  markDone(store, second.id);
  store.addAttempt(finishedAttempt(first.id));
  store.addAttempt(finishedAttempt(second.id));

  const archived = archiveRun(store, { runId: "run-20261128-120000" });

  assert.equal(archived.runId, "run-20261128-120000");
  assert.equal(archived.path, join(store.stateDir, "runs", "run-20261128-120000", "tickets.yaml"));
  assert.deepEqual({ tickets: archived.tickets, attempts: archived.attempts }, { tickets: 2, attempts: 2 });
  assert.ok(existsSync(archived.path));

  const snapshot = parse(readFileSync(archived.path, "utf8")) as StoreFile;
  assert.deepEqual(
    snapshot.tickets.map((ticket) => ticket.id),
    ["feat-one", "fix-two"],
  );
  assert.equal(snapshot.attempts.length, 2);

  assert.deepEqual(store.tickets, []);
  assert.deepEqual(store.attempts, []);
  const reloaded = TicketStore.load(store.stateDir);
  assert.deepEqual(reloaded.tickets, []);
  assert.deepEqual(reloaded.attempts, []);
});

test("archiveRun refuses while any ticket is not terminal", (t) => {
  const store = newStore(t);
  store.create({ id: "feat-done", title: "Done", status: "done" });
  store.create({ id: "feat-open", title: "Open" });

  assert.throws(() => archiveRun(store, { runId: "run-refused" }), (error: unknown) => {
    assert.ok(error instanceof AgencyError);
    assert.match(error.message, /not terminal/);
    assert.match(error.message, /feat-open=pending/);
    return true;
  });
  assert.equal(existsSync(join(store.stateDir, "runs", "run-refused", "tickets.yaml")), false);
  assert.equal(store.tickets.length, 2, "store untouched on refusal");
});

test("archiveRun force archives open work anyway", (t) => {
  const store = newStore(t);
  store.create({ id: "feat-open", title: "Open" });

  const archived = archiveRun(store, { runId: "run-forced", force: true });

  assert.equal(archived.tickets, 1);
  assert.deepEqual(store.tickets, []);
  const snapshot = parse(readFileSync(archived.path, "utf8")) as StoreFile;
  assert.equal(snapshot.tickets[0].id, "feat-open");
});

test("default run id is timestamped and traversal-safe ids are rejected", (t) => {
  const store = newStore(t);
  store.create({ id: "feat-done", title: "Done", status: "done" });

  const archived = archiveRun(store, { now: new Date("2026-11-28T12:34:56.789Z") });
  assert.equal(archived.runId, "run-20261128-123456");
  assert.equal(archived.path, join(store.stateDir, "runs", "run-20261128-123456", "tickets.yaml"));

  assert.throws(
    () => archiveRun(store, { runId: "../escape" }),
    /invalid run id/,
  );
});

test("a fresh ticket can be created and claimed after an archive", async (t) => {
  const store = newStore(t);
  const old = store.create({ id: "feat-old", title: "Old" });
  markDone(store, old.id);
  archiveRun(store, { runId: "run-first" });

  const fresh = store.create({ id: "feat-fresh", title: "Fresh" });
  store.transition(fresh.id, "ready");
  const { attempt } = await new Scheduler(store, slots).claim(fresh.id);

  assert.equal(store.require(fresh.id).status, "in_progress");
  assert.equal(attempt.ticket, fresh.id);
  assert.equal(store.openAttempts().length, 1);
  assert.deepEqual(TicketStore.load(store.stateDir).tickets.map((ticket) => ticket.id), ["feat-fresh"]);
});
