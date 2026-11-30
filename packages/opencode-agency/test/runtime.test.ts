import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preFlight } from "agency-core";
import { setupAgency } from "../src/index.js";
import type {
  AgencyContext,
  CommandEditor,
  PermissionRule,
  ToolDefinition,
  ToolEditor,
} from "../src/host.js";

// The autoInit remedy commits in a fresh repo where the fixture's local git
// identity is gone; keep the tests independent of the machine's git config.
process.env.GIT_AUTHOR_NAME ??= "agency";
process.env.GIT_AUTHOR_EMAIL ??= "agency@example.invalid";
process.env.GIT_COMMITTER_NAME ??= "agency";
process.env.GIT_COMMITTER_EMAIL ??= "agency@example.invalid";

type CommandDefinition = Parameters<CommandEditor["add"]>[0];

interface Fixture {
  /** Temporary workspace the runtime is anchored to. */
  root: string;
  ctx: AgencyContext;
  tools: Map<string, ToolDefinition>;
  commands: Map<string, CommandDefinition>;
  sessions: { id: string; title: string }[];
  switches: { sessionID: string; providerID: string; model: string }[];
  updates: { sessionID: string; permissions: PermissionRule[] }[];
  prompts: { sessionID: string; text: string }[];
  synthetics: string[];
  stateDir: string;
}

function makeHost(t: TestContext, options: Record<string, unknown> = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "opencode-agency-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Dispatch creates a real per-ticket worktree, so the workspace must be a repo.
  execFileSync("git", ["init", "-q", "-b", "integration"], { cwd: root });
  execFileSync("git", ["config", "user.email", "agency@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "agency"], { cwd: root });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root });
  const stateDir = join(root, ".agency");

  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandDefinition>();
  const sessions: Fixture["sessions"] = [];
  const switches: Fixture["switches"] = [];
  const updates: Fixture["updates"] = [];
  const prompts: Fixture["prompts"] = [];
  const synthetics: Fixture["synthetics"] = [];
  const skills = new Map<string, { id: string }>();
  let counter = 0;

  const ctx: AgencyContext = {
    location: { directory: root },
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
        gitBlockers: [],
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
      synthetic: async ({ text }) => {
        synthetics.push(text);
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

  return { root, ctx, tools, commands, sessions, switches, updates, prompts, synthetics, stateDir };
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

test("registers all 15 coordination tools and 5 agency commands", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  assert.equal(fixture.tools.size, 15);
  assert.deepEqual(
    [...fixture.tools.keys()].sort(),
    [
      "board_post",
      "board_read",
      "tickets_abort",
      "tickets_archive",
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

test("tickets_archive snapshots finished work, keeps board history, and a fresh run dispatches", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.store.create({ id: "feat-done", title: "Done", status: "done" });
  runtime.store.create({ id: "chore-closed", title: "Closed", status: "cancelled" });
  runtime.board.post("team", { slot: "pm", kind: "decision", text: "run one closed", refs: ["feat-done"] });

  const archive = fixture.tools.get("tickets_archive")!;
  const archived = JSON.parse((await archive.execute({ runId: "run-one" }, {})).content) as {
    runId: string;
    path: string;
    tickets: number;
    attempts: number;
  };
  assert.equal(archived.runId, "run-one");
  assert.equal(archived.path, join(fixture.stateDir, "runs", "run-one", "tickets.yaml"));
  assert.deepEqual({ tickets: archived.tickets, attempts: archived.attempts }, { tickets: 2, attempts: 0 });
  assert.ok(existsSync(archived.path));
  assert.deepEqual(runtime.store.tickets, []);

  // Board detail on the emptied store still renders and the thread history survives.
  const detail = runtime.boardDetail(10);
  assert.match(detail, /run one closed/);
  assert.doesNotMatch(detail, /feat-done \[done\]/);

  // Open work cannot be archived silently...
  runtime.stage([{ id: "feat-open", title: "Open", scope: ["src/a/**"], acceptance: ["true"] }]);
  await assert.rejects(archive.execute({}, {}), /not terminal/);
  assert.equal(runtime.store.require("feat-open").status, "pending");

  // ...unless forced, after which a brand-new graph stages and dispatches normally.
  const forced = JSON.parse((await archive.execute({ runId: "run-forced", force: "true" }, {})).content);
  assert.equal(forced.tickets, 1);
  runtime.stage([{ id: "feat-fresh", title: "Fresh", scope: ["src/b/**"], acceptance: ["true"] }]);
  await runtime.promote();
  assert.equal(runtime.store.require("feat-fresh").status, "in_progress");
  assert.equal(fixture.sessions.length, 1);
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
  const worktree = join(fixture.stateDir, "worktrees", "feat-add-login-endpoint");
  assert.ok(text.includes(`Your worktree is ${worktree}`), "prompt names the worktree path");
  assert.match(text, /as the working directory \(cwd\)/);
  assert.match(text, /no \.agency\/; state lives with the PM — do not read board files/);
  assert.equal(existsSync(worktree), true);
});

test("parentless session fallback is surfaced as a mirror note", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());
  runtime.noteControlSession("pm");
  const create = fixture.ctx.session.create;
  fixture.ctx.session.create = async (input) => {
    if (input.parentID) throw new Error("parentID unsupported");
    return create(input);
  };

  runtime.stage([
    { id: "feat-top-level", title: "Top level", scope: ["src/a/**"], acceptance: ["true"] },
  ]);
  await runtime.promote();

  assert.ok(
    fixture.synthetics.some((text) => /parent session unavailable/.test(text)),
    "fallback is mirrored instead of silent",
  );
  assert.equal(runtime.store.require("feat-top-level").status, "in_progress");
});

test("abort removes the aborted attempt's worktree", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-abort", title: "Abort", scope: ["src/a/**"], acceptance: ["true"] },
  ]);
  await runtime.promote();
  const worktree = join(fixture.stateDir, "worktrees", "feat-abort");
  assert.equal(existsSync(worktree), true);

  const parked = await runtime.abort();
  assert.deepEqual(parked, ["feat-abort"]);
  assert.equal(existsSync(worktree), false);
  assert.equal(runtime.store.require("feat-abort").status, "blocked");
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

test("reload: external roster.yaml and tickets.yaml edits take effect on next promote", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const externalTicket = [
    "version: 1",
    "tickets:",
    "  - id: feat-external",
    "    title: External ticket",
    "    status: pending",
    "    deps: []",
    "    scope: []",
    "    acceptance: []",
    "    branch: tickets/feat-external",
    "    commits: []",
    "    notes: []",
    "attempts: []",
  ].join("\n");
  const externalRoster = [
    "version: 1",
    "slots:",
    "  - slot: worker",
    "    provider: opencode-go",
    "    model: deepseek-v4.1-flash",
    "    scope: []",
    "    skills: []",
    "    persona: External worker persona.",
  ].join("\n");
  writeFileSync(join(mkdirSync(fixture.stateDir, { recursive: true }) ?? fixture.stateDir, "tickets.yaml"), externalTicket + "\n");
  writeFileSync(join(fixture.stateDir, "roster.yaml"), externalRoster + "\n");

  await runtime.promote();

  assert.equal(fixture.prompts.length, 1);
  const text = fixture.prompts[0].text;
  assert.match(text, /External ticket/);
  assert.match(text, /External worker persona\./);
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

test("pump promotes deps-satisfied tickets after merge without re-approval", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT] });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  runtime.stage([
    { id: "feat-scaffold", title: "Scaffold", scope: ["src/a/**"], acceptance: ["true"] },
    {
      id: "feat-dependent",
      title: "Dependent",
      deps: ["feat-scaffold"],
      scope: ["src/b/**"],
      acceptance: ["true"],
    },
  ]);
  await runtime.promote();
  assert.equal(fixture.prompts.filter((p) => p.text.includes("TICKET feat-scaffold")).length, 1);
  assert.equal(runtime.store.require("feat-dependent").status, "pending");

  const attemptId = runtime.store.require("feat-scaffold").attemptId!;
  await runtime.report({ ticketId: "feat-scaffold", attemptId, commits: ["abc123"] });
  await runtime.merge("feat-scaffold");

  assert.equal(runtime.store.require("feat-dependent").status, "in_progress");
  assert.equal(fixture.prompts.filter((p) => p.text.includes("TICKET feat-dependent")).length, 1);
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

async function initPrompt(fixture: Fixture): Promise<string> {
  const init = fixture.commands.get("agency-init")!;
  await init.execute({ sessionID: "pm", prompt: { text: "" }, delivery: undefined });
  return fixture.prompts[0].text;
}

test("agency-init asks the git-init blocking question when the folder is not a repo", async (t) => {
  const fixture = makeHost(t);
  rmSync(join(fixture.root, ".git"), { recursive: true, force: true });
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await initPrompt(fixture);

  assert.match(text, /git repository: no/);
  assert.match(text, /BLOCKER/);
  assert.match(text, /git init/);
  assert.match(text, /proceed without a repo/);
});

test("agency-init proposes coder + infra first-hire drafts for a monorepo", async (t) => {
  const fixture = makeHost(t);
  writeFileSync(
    join(fixture.root, "package.json"),
    JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
  );
  mkdirSync(join(fixture.root, "packages", "api"), { recursive: true });
  writeFileSync(
    join(fixture.root, "packages", "api", "package.json"),
    JSON.stringify({ name: "api" }),
  );
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await initPrompt(fixture);

  assert.match(text, /layout: monorepo/);
  assert.match(text, /- coder:/);
  assert.match(text, /- infra:/);
});

test("agency-init proposes no executor hires for a docs-only folder", async (t) => {
  const fixture = makeHost(t);
  writeFileSync(join(fixture.root, "README.md"), "# Docs only\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await initPrompt(fixture);

  assert.match(text, /layout: docs-only/);
  assert.match(text, /NO executor hires/);
  assert.doesNotMatch(text, /\bcoder\b/);
  assert.doesNotMatch(text, /\binfra\b/);
});

test("agency-init never proposes replacing an existing roster.yaml slot", async (t) => {
  const fixture = makeHost(t);
  mkdirSync(fixture.stateDir, { recursive: true });
  writeFileSync(join(fixture.stateDir, "roster.yaml"), EXTERNAL_ROSTER + "\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await initPrompt(fixture);

  assert.match(text, /EXISTING ROSTER/);
  assert.match(text, /worker/);
  assert.match(text, /Do not propose replacing/);
  assert.doesNotMatch(text, /- coder:/);
});

/** Real preflight with stubbed gh so the tests never depend on the host login. */
const REAL_PREFLIGHT = (dir: string, branch: string) =>
  preFlight(dir, branch, async () => ({ loggedIn: true, account: "test" }));

const LOGGED_OUT_PREFLIGHT = (dir: string, branch: string) =>
  preFlight(dir, branch, async () => ({ loggedIn: false }));

function writeCharter(fixture: Fixture, text: string): void {
  mkdirSync(fixture.stateDir, { recursive: true });
  writeFileSync(join(fixture.stateDir, "agency.yaml"), text);
}

test("autoInit: charter grant runs the git remedy, then preflight passes", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT], preFlight: REAL_PREFLIGHT });
  rmSync(join(fixture.root, ".git"), { recursive: true, force: true });
  writeFileSync(join(fixture.root, "README.md"), "# demo\n");
  writeCharter(fixture, "autoInit: granted\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await runtime.preFlightText();
  assert.match(text, /autoInit \(charter grant\)/);
  assert.match(text, /PREFLIGHT: OK/);
  assert.doesNotMatch(text, /BLOCKER/);
  assert.match(
    execFileSync("git", ["branch", "--list", "integration"], { cwd: fixture.root }).toString(),
    /integration/,
  );

  runtime.stage([
    { id: "feat-after-remedy", title: "After remedy", scope: ["README.md"], acceptance: ["true"] },
  ]);
  await runtime.promote();
  assert.equal(runtime.store.require("feat-after-remedy").status, "in_progress");
});

test("autoInit: no charter grant keeps the git blocker and runs no remedy", async (t) => {
  const fixture = makeHost(t, { preFlight: REAL_PREFLIGHT });
  rmSync(join(fixture.root, ".git"), { recursive: true, force: true });
  writeFileSync(join(fixture.root, "README.md"), "# demo\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await runtime.preFlightText();
  assert.match(text, /BLOCKER/);
  assert.match(text, /not a git repository/);
  assert.match(text, /PREFLIGHT: BLOCKED/);
  await assert.rejects(runtime.promote(), /preflight blocked/);
  assert.equal(existsSync(join(fixture.root, ".git")), false, "remedy must not run without a grant");
});

test("autoInit: a remedy that still fails is an error, not a blocker loop", async (t) => {
  const fixture = makeHost(t, { slots: [DEV_SLOT], preFlight: REAL_PREFLIGHT });
  rmSync(join(fixture.root, ".git"), { recursive: true, force: true });
  writeFileSync(join(fixture.root, "README.md"), "# demo\n");
  writeCharter(fixture, "autoInit: granted\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  chmodSync(fixture.root, 0o555);
  try {
    await assert.rejects(runtime.preFlightText(), /autoInit remedy failed/);
  } finally {
    chmodSync(fixture.root, 0o755);
  }
  assert.equal(existsSync(join(fixture.root, ".git")), false);
});

test("autoInit: GitHub login stays a hard blocker even with the grant", async (t) => {
  const fixture = makeHost(t, { preFlight: LOGGED_OUT_PREFLIGHT });
  writeCharter(fixture, "autoInit: granted\n");
  const runtime = await setupAgency(fixture.ctx);
  t.after(() => runtime.stop());

  const text = await runtime.preFlightText();
  assert.match(text, /GitHub: not logged in/);
  assert.match(text, /PREFLIGHT: BLOCKED/);
  assert.doesNotMatch(text, /autoInit \(charter grant\)/);
  await assert.rejects(runtime.promote(), /preflight blocked/);
});

