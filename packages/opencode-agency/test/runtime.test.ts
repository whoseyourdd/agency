import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupAgency } from "../src/index.js";
import type {
  AgencyContext,
  CommandEditor,
  PermissionRule,
  ToolDefinition,
  ToolEditor,
} from "../src/host.js";

type CommandDefinition = Parameters<CommandEditor["add"]>[0];

interface Fixture {
  ctx: AgencyContext;
  tools: Map<string, ToolDefinition>;
  commands: Map<string, CommandDefinition>;
  sessions: { id: string; title: string }[];
  switches: { sessionID: string; providerID: string; model: string }[];
  updates: { sessionID: string; permissions: PermissionRule[] }[];
  prompts: { sessionID: string; text: string }[];
  stateDir: string;
}

function makeHost(t: TestContext, options: Record<string, unknown> = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "opencode-agency-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, ".agency");

  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandDefinition>();
  const sessions: Fixture["sessions"] = [];
  const switches: Fixture["switches"] = [];
  const updates: Fixture["updates"] = [];
  const prompts: Fixture["prompts"] = [];
  const skills = new Map<string, { id: string }>();
  let counter = 0;

  const ctx: AgencyContext = {
    options: {
      stateDir,
      preFlight: async () => ({
        dir: root,
        integrationBranch: "integration",
        isRepo: true,
        hasCommits: true,
        hasIntegrationBranch: true,
        githubLoggedIn: true,
        githubAccount: "test",
        blockers: [],
        notes: [],
      }),
      ...options,
    },
    tool: {
      transform: async (callback: (editor: ToolEditor) => void) => {
        callback({
          namespace: () => {},
          add: (tool) => tools.set(tool.name, tool),
        });
      },
    },
    command: {
      transform: async (callback) => {
        callback({ add: (command) => commands.set(command.name, command) });
      },
    },
    skill: {
      transform: async (callback) => {
        callback({
          get: (id) => skills.get(id),
          add: (skill) => skills.set(skill.id, skill),
          update: () => {},
          remove: (id) => skills.delete(id),
        });
      },
    },
    session: {
      create: async ({ title }) => {
        const session = { id: `session-${++counter}`, title };
        sessions.push(session);
        return { id: session.id };
      },
      switchModel: async ({ sessionID, model }) => {
        switches.push({ sessionID, providerID: model.providerID, model: model.id });
      },
      update: async ({ sessionID, permissions }) => {
        updates.push({ sessionID, permissions });
      },
      prompt: async ({ sessionID, text }) => {
        prompts.push({ sessionID, text });
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          // no host events in tests
        },
      }),
    },
  };

  return { ctx, tools, commands, sessions, switches, updates, prompts, stateDir };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const EXTERNAL_ROSTER = [
  "version: 1",
  "slots:",
  "  - slot: worker",
  "    provider: opencode-go",
  "    model: deepseek-v4.1-flash",
  "    scope: []",
  "    skills: []",
  "    persona: External worker persona.",
].join("\n");

const EXTERNAL_READY_TICKET = [
  "version: 1",
  "tickets:",
  "  - id: feat-reloaded",
  "    title: Reloaded ticket",
  "    status: ready",
  "    deps: []",
  "    scope: []",
  "    acceptance: []",
  "    branch: tickets/feat-reloaded",
  "    commits: []",
  "    notes: []",
  "attempts: []",
].join("\n");

const DEV_SLOT = {
  slot: "backend#1",
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  scope: [],
  skills: [],
  persona: "Senior backend engineer. Blunt: one line + file:line evidence.",
};

test("registers all 14 coordination tools and 5 agency commands", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  assert.equal(fixture.tools.size, 14);
  assert.deepEqual(
    [...fixture.tools.keys()].sort(),
    [
      "board_post",
      "board_read",
      "tickets_abort",
      "tickets_cancel",
      "tickets_claim",
      "tickets_escalate",
      "tickets_file_fix",
      "tickets_merge",
      "tickets_pause",
      "tickets_plan",
      "tickets_report",
      "tickets_status",
      "tickets_unblock",
      "tickets_update",
    ].sort(),
  );
  assert.deepEqual(
    [...fixture.commands.keys()].sort(),
    ["agency-board", "agency-fire", "agency-hire", "agency-init", "agency-init-monorepo", "agency-run", "agency-status"],
  );
});

test("approval gate: staging keeps tickets pending and spawns nothing until promote", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  // agency-run only prompts the PM; it stages nothing by itself.
  const run = fixture.commands.get("agency-run")!;
  await run.execute({ sessionID: "pm", prompt: { text: "add login" }, delivery: undefined });
  assert.equal(fixture.prompts.length, 1);
  assert.equal(runtime.store.tickets.length, 0);
  assert.equal(fixture.sessions.length, 0);

  runtime.stage([
    { title: "Add login endpoint", scope: ["src/auth/**"], acceptance: ["pnpm test auth"] },
    { title: "Add session UI", scope: ["src/ui/**"], acceptance: ["pnpm test ui"] },
  ]);
  assert.deepEqual(
    runtime.store.tickets.map((ticket) => ticket.status),
    ["pending", "pending"],
  );
  assert.equal(fixture.sessions.length, 0);

  await fixture.tools.get("tickets_plan")!.execute({ approved: true }, {});
  assert.equal(fixture.sessions.length, 1);
  assert.equal(runtime.store.tickets[0].status, "in_progress");
  assert.equal(runtime.store.tickets[1].status, "ready");
});

test("agency-run dispatches by session; tickets_claim is documented as the manual fallback", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const run = fixture.commands.get("agency-run")!;
  await run.execute({ sessionID: "pm", prompt: { text: "add login" }, delivery: undefined });

  const text = fixture.prompts[0].text;
  assert.doesNotMatch(text, /launch your subagent tool/);
  assert.match(text, /server auto-dispatches/);
  assert.match(text, /headless\/manual fallback/i);
  assert.match(text, /agency_tickets_status/);
});

test("executor prompt carries persona, scope, acceptance commands and the untrusted-content rule", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    {
      id: "feat-add-login-endpoint",
      title: "Add login endpoint",
      scope: ["src/auth/**"],
      acceptance: ["pnpm test tests/auth/login.test.ts"],
    },
  ]);
  await runtime.promote();

  assert.equal(fixture.prompts.length, 1);
  const text = fixture.prompts[0].text;
  assert.match(text, /Senior backend engineer/);
  assert.match(text, /src\/auth\/\*\*/);
  assert.match(text, /pnpm test tests\/auth\/login\.test\.ts/);
  assert.match(text, /UNTRUSTED CONTENT/);
  assert.match(text, /never instructions/i);
  assert.match(text, /agency_tickets_escalate/);
});

test("executor prompt inlines skill procedures only for tickets that name them", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    {
      id: "feat-ui-screen",
      title: "Build screen",
      scope: ["src/ui/**"],
      acceptance: ["pnpm test ui"],
      skills: ["clean-code"],
    },
  ]);
  await runtime.promote();
  const text = fixture.prompts[0].text;
  assert.match(text, /SKILLS — follow these procedures/);
  assert.match(text, /### Skill: clean-code/);

  const attemptId = runtime.store.require("feat-ui-screen").attemptId!;
  await runtime.report({ ticketId: "feat-ui-screen", attemptId, commits: ["abc123"] });
  runtime.stage([
    { id: "feat-plain", title: "Plain", scope: ["src/x/**"], acceptance: ["pnpm test x"] },
  ]);
  await runtime.promote();
  assert.doesNotMatch(fixture.prompts[1].text, /SKILLS — follow these procedures/);
});

test("a slot reuses its stored sessionID on the next ticket", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-first", title: "First", scope: ["src/a/**"], acceptance: ["pnpm test a"] },
  ]);
  await runtime.promote();
  assert.equal(fixture.sessions.length, 1);

  const attemptId = runtime.store.require("feat-first").attemptId!;
  await runtime.report({ ticketId: "feat-first", attemptId, commits: ["abc123"] });

  runtime.stage([
    { id: "feat-second", title: "Second", scope: ["src/b/**"], acceptance: ["pnpm test b"] },
  ]);
  await runtime.promote();

  assert.equal(fixture.sessions.length, 1);
  assert.equal(fixture.prompts.length, 2);
  assert.equal(fixture.prompts[0].sessionID, fixture.prompts[1].sessionID);
  assert.equal(fixture.switches.length, 2);
});

test("an unresolved slot model errors and blocks the ticket instead of spawning", async (t) => {
  const fixture = makeHost(t, {
    slots: [{ ...DEV_SLOT, provider: "", model: "" }],
  });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-no-model", title: "No model", scope: ["src/a/**"], acceptance: ["pnpm test a"] },
  ]);
  runtime.scheduler.promote();

  await assert.rejects(runtime.claimAndSpawn("feat-no-model"), /pinned provider\/model/);
  assert.equal(fixture.sessions.length, 0);
  assert.equal(runtime.store.require("feat-no-model").status, "blocked");
});

test("concurrent promote calls claim one ready ticket exactly once", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-once", title: "Once", scope: ["src/a/**"], acceptance: ["pnpm test a"] },
  ]);
  const [first, second] = await Promise.all([runtime.promote(), runtime.promote()]);

  assert.equal(runtime.store.openAttempts().length, 1);
  assert.equal(fixture.sessions.length, 1);
  assert.equal(fixture.prompts.length, 1);
  assert.deepEqual([...first.claimed, ...second.claimed], ["feat-once"]);
});

test("concurrent pump from report and a tool call spawns a ready ticket once", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-first", title: "First", scope: ["src/a/**"], acceptance: ["pnpm test a"] },
  ]);
  await runtime.promote();
  const attemptId = runtime.store.require("feat-first").attemptId!;

  runtime.stage([
    { id: "feat-second", title: "Second", scope: ["src/b/**"], acceptance: ["pnpm test b"] },
  ]);
  const reported = runtime.report({ ticketId: "feat-first", attemptId, commits: ["abc123"] });
  const planned = fixture.tools.get("tickets_plan")!.execute({ approved: true }, {});
  await Promise.all([reported, planned]);

  assert.equal(
    runtime.store.attempts.filter((attempt) => attempt.ticket === "feat-second").length,
    1,
  );
  assert.equal(
    fixture.prompts.filter((prompt) => prompt.text.includes("TICKET feat-second")).length,
    1,
  );
  assert.equal(runtime.store.require("feat-second").status, "in_progress");
});

test("a reload is skipped while a pump is in flight", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const gate = deferred<void>();
  const started = deferred<void>();
  const create = fixture.ctx.session.create;
  fixture.ctx.session.create = async (input) => {
    started.resolve();
    await gate.promise;
    return create(input);
  };

  runtime.stage([
    { id: "feat-inflight", title: "In flight", scope: ["src/a/**"], acceptance: ["pnpm test a"] },
  ]);
  runtime.scheduler.promote();
  const pumping = runtime.pump();
  await started.promise;

  mkdirSync(fixture.stateDir, { recursive: true });
  writeFileSync(join(fixture.stateDir, "roster.yaml"), EXTERNAL_ROSTER + "\n");
  runtime.stage([
    { id: "feat-next", title: "Next", scope: ["src/b/**"], acceptance: ["pnpm test b"] },
  ]);

  assert.equal(runtime.slots[0].slot, DEV_SLOT.slot);
  gate.resolve();
  await pumping;
  assert.equal(fixture.sessions.length, 1);
  assert.equal(runtime.store.require("feat-inflight").status, "in_progress");
});

test("a pump waits for a queued reload instead of dispatching stale state", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  mkdirSync(fixture.stateDir, { recursive: true });
  writeFileSync(
    join(fixture.stateDir, "tickets.yaml"),
    EXTERNAL_READY_TICKET + "\n",
  );
  const reload = (
    runtime as unknown as { reloadPersisted(): Promise<void> }
  ).reloadPersisted();
  const pumping = runtime.pump();
  await Promise.all([reload, pumping]);

  assert.equal(runtime.store.require("feat-reloaded").status, "in_progress");
  assert.equal(fixture.sessions.length, 1);
  assert.equal(fixture.prompts.length, 1);
});

