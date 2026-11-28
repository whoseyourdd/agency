import test from "node:test";
import assert from "node:assert/strict";
import {
  ScriptedExecutor,
  type Attempt,
  type ExecutorContext,
  type Ticket,
} from "../src/index.js";

const ticket: Ticket = {
  id: "FEAT#001",
  title: "fake",
  status: "in_progress",
  deps: [],
  scope: ["src/**"],
  acceptance: ["true"],
  parent: null,
  escalations: 0,
  assignee: "backend#1",
  branch: "tickets/ticket-FEAT-001",
  commits: [],
  notes: [],
};

const attempt: Attempt = {
  attempt_id: "11111111-1111-4111-8111-111111111111",
  ticket: ticket.id,
  slot: "backend#1",
  startedAt: new Date().toISOString(),
  status: "open",
};

const ctx: ExecutorContext = { stateDir: ".agency", acceptanceCmdTimeoutSec: 300 };

test("scripted scenarios return the expected executor results", async () => {
  const succeed = await new ScriptedExecutor("succeed").run(ticket, attempt, "/tmp/wt", ctx);
  assert.deepEqual(succeed, { ok: true, commits: ["scripted-FEAT#001"] });

  const fail = await new ScriptedExecutor("fail-criteria").run(ticket, attempt, "/tmp/wt", ctx);
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.commits, []);

  const escalate = await new ScriptedExecutor("escalate").run(ticket, attempt, "/tmp/wt", ctx);
  assert.equal(escalate.ok, false);
  assert.match(escalate.finding ?? "", /missing prerequisite/);

  const outOfScope = await new ScriptedExecutor("out-of-scope-write").run(ticket, attempt, "/tmp/wt", ctx);
  assert.equal(outOfScope.ok, true);
  assert.match(outOfScope.finding ?? "", /outside ticket scope/);

  const secret = await new ScriptedExecutor("secret-commit").run(ticket, attempt, "/tmp/wt", ctx);
  assert.equal(secret.ok, true);
  assert.match(secret.finding ?? "", /secret/);
});

test("a scripted scenario list is consumed in order, last one repeating", async () => {
  const scripted = new ScriptedExecutor(["fail-criteria", "succeed"]);
  const first = await scripted.run(ticket, attempt, "/tmp/wt", ctx);
  const second = await scripted.run(ticket, attempt, "/tmp/wt", ctx);
  const third = await scripted.run(ticket, attempt, "/tmp/wt", ctx);
  assert.equal(first.ok, false);
  assert.equal(second.ok, true);
  assert.equal(third.ok, true);
  assert.equal(scripted.calls.length, 3);
  assert.equal(scripted.calls[0]?.attempt, attempt.attempt_id);
});

test("hang never settles", async () => {
  const pending = await Promise.race([
    new ScriptedExecutor("hang").run(ticket, attempt, "/tmp/wt", ctx).then(() => "settled"),
    new Promise<string>((resolve) => setTimeout(() => resolve("hanging"), 10)),
  ]);
  assert.equal(pending, "hanging");
});
