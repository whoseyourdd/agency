import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgencyError,
  StateLock,
  TicketStore,
  mergeTicket,
} from "../src/index.js";

function newStateDir(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "agency-state-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "state");
}

test("concurrent saves from two stores keep both writers' tickets", (t) => {
  const stateDir = newStateDir(t);
  const first = TicketStore.load(stateDir);
  const second = TicketStore.load(stateDir);

  first.create({ prefix: "feat", title: "first" });
  second.create({ prefix: "feat", title: "second" });

  const reloaded = TicketStore.load(stateDir);
  assert.deepEqual(
    reloaded.tickets.map((ticket) => ticket.id).sort(),
    ["feat-first", "feat-second"],
  );
  assert.equal(existsSync(join(stateDir, "state.lock")), false, "lock released after save");
});

test("a live lock rejects a second writer with the holder's pid", (t) => {
  const stateDir = newStateDir(t);
  const store = TicketStore.load(stateDir);
  store.create({ prefix: "feat", title: "seed" });

  const held = new StateLock(join(stateDir, "state.lock"));
  held.acquire();
  t.after(() => held.release());

  assert.throws(
    () => store.save(),
    (error: unknown) =>
      error instanceof AgencyError &&
      /cannot write .*tickets\.yaml/.test(error.message) &&
      new RegExp(`state locked by pid ${process.pid}`).test(error.message),
  );
  // The rejected writer must not delete the live holder's lockfile.
  assert.equal(existsSync(join(stateDir, "state.lock")), true);
  assert.equal(held.read()?.pid, process.pid);
});

test("a stale lock left by a crashed writer is broken and the save proceeds", (t) => {
  const stateDir = newStateDir(t);
  const file = join(stateDir, "state.lock");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ pid: 999_999, heartbeat: new Date(Date.now() - 10 * 60_000).toISOString() }),
  );

  const store = TicketStore.load(stateDir);
  store.create({ prefix: "feat", title: "recovered" });

  assert.equal(TicketStore.load(stateDir).get("feat-recovered")?.title, "recovered");
  assert.equal(existsSync(file), false, "stale lock broken, fresh lock released");
});

test("merge with a held merge lock fails cleanly and blocks the ticket", async (t) => {
  const stateDir = newStateDir(t);
  const store = TicketStore.load(stateDir);
  const ticket = store.create({
    prefix: "feat",
    title: "gated merge",
    status: "review",
    scope: ["src/**"],
  });

  const held = new StateLock(join(stateDir, "merge.lock"));
  held.acquire();
  t.after(() => held.release());

  const result = await mergeTicket(store, ticket.id, {
    repo: stateDir,
    acceptanceCmdTimeoutSec: 5,
  });

  assert.equal(result.ok, false);
  assert.match(result.finding ?? "", new RegExp(`merge refused: state locked by pid ${process.pid}`));
  assert.equal(result.ticket.status, "blocked");
  assert.equal(store.get(ticket.id)?.status, "blocked");
  assert.match(store.get(ticket.id)?.notes.at(-1) ?? "", /merge refused/);
});
