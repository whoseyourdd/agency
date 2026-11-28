import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { startBoardServer, type RunningBoard } from "../src/server.js";

const upstreamServers: Server[] = [];
const boards: RunningBoard[] = [];

afterEach(async () => {
  while (boards.length > 0) await boards.pop()?.close();
  await Promise.all(
    upstreamServers.splice(0).map(
      (server) =>
        new Promise<void>((closed) => {
          server.close(() => closed());
          server.closeAllConnections();
        }),
    ),
  );
});

function assistant(id: string, sessionID: string, createdAt: number, cost: number, input: number, output: number) {
  return {
    id,
    sessionID,
    role: "assistant",
    time: { created: createdAt, completed: createdAt + 1 },
    parentID: "u1",
    modelID: "test-model",
    providerID: "test-provider",
    mode: "build",
    path: { cwd: "/repo", root: "/repo" },
    cost,
    tokens: { input, output, reasoning: 0, cache: { read: 0, write: 0 } },
  };
}

const MESSAGES = [
  assistant("m1", "ses-coder", Date.parse("2026-01-01T00:05:00.000Z"), 1.5, 100, 50),
  assistant("m2", "ses-coder", Date.parse("2026-01-01T00:15:00.000Z"), 2, 10, 5),
  assistant("m3", "ses-coder", Date.parse("2026-01-01T00:25:00.000Z"), 0.25, 20, 10),
  assistant("m4", "ses-coder", Date.parse("2026-01-01T00:30:00.000Z"), 0.75, 30, 15),
].map((info) => ({ info, parts: [] }));

function ticket(id: string, status: string, title: string): string {
  return `  - id: ${id}
    title: ${title}
    status: ${status}
    deps: []
    scope: []
    acceptance: []
    parent: null
    escalations: 0
    assignee: coder
    branch: tickets/${id}
    commits: []
    notes: []
    attemptId: null
    failures: 0
    skills: []
`;
}

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "agency-board-costs-"));
  mkdirSync(join(root, ".agency", "boards"), { recursive: true });
  writeFileSync(
    join(root, ".agency", "tickets.yaml"),
    `version: 1
tickets:
${ticket("feat-a", "done", "First ticket")}${ticket("feat-b", "in_progress", "Second ticket")}attempts:
  - attempt_id: a1
    ticket: feat-a
    slot: coder
    startedAt: 2026-01-01T00:00:00.000Z
    endedAt: 2026-01-01T00:10:00.000Z
    status: done
  - attempt_id: a2
    ticket: feat-b
    slot: coder
    startedAt: 2026-01-01T00:20:00.000Z
    status: open
`,
  );
  return root;
}

async function upstream(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  upstreamServers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function opencode(): Promise<string> {
  return upstream((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://local").pathname;
    response.writeHead(200, { "content-type": "application/json" });
    if (pathname === "/session") {
      response.end(
        JSON.stringify([
          {
            id: "ses-coder",
            projectID: "p1",
            directory: "/repo",
            title: "agency:coder",
            version: "1.0.0",
            time: { created: 1, updated: 2 },
          },
        ]),
      );
      return;
    }
    if (pathname === "/session/ses-coder/message") {
      response.end(JSON.stringify(MESSAGES));
      return;
    }
    response.writeHead(404);
    response.end();
  });
}

async function board(opencodeUrl: string): Promise<string> {
  const root = workspace();
  const staticDir = join(root, "public");
  mkdirSync(staticDir);
  const running = await startBoardServer({
    repoRoot: root,
    staticDir,
    opencodeUrl,
    guards: { ticketBudgetUsd: 3, runBudgetUsd: 12 },
    port: 0,
  });
  boards.push(running);
  return `http://127.0.0.1:${new URL(running.url).port}`;
}

interface CostResponse {
  costs: {
    available: boolean;
    tickets: Record<string, { usd: number; tokens: number }>;
    run: { usd: number; tokens: number };
    guards: { ticketBudgetUsd: number; runBudgetUsd: number };
    error?: string;
  };
}

test("/api/state attributes session spend to ticket attempts and run totals", async () => {
  const base = await board(await opencode());
  const response = await fetch(`${base}/api/state`);
  const state = (await response.json()) as CostResponse;

  assert.equal(response.status, 200);
  assert.equal(state.costs.available, true);
  assert.equal(state.costs.tickets["feat-a"]?.usd, 1.5);
  assert.equal(state.costs.tickets["feat-a"]?.tokens, 150);
  assert.equal(state.costs.tickets["feat-b"]?.usd, 1);
  assert.equal(state.costs.tickets["feat-b"]?.tokens, 75);
  // Spend between attempts belongs to the run but not to a ticket.
  assert.equal(state.costs.run.usd, 4.5);
  assert.equal(state.costs.run.tokens, 240);
  assert.deepEqual(state.costs.guards, { ticketBudgetUsd: 3, runBudgetUsd: 12 });
});

test("/api/state keeps serving when the OpenCode cost source is unavailable", async () => {
  const base = await board("http://127.0.0.1:1");
  const response = await fetch(`${base}/api/state`);
  const state = (await response.json()) as CostResponse;

  assert.equal(response.status, 200);
  assert.equal(state.costs.available, false);
  assert.equal(state.costs.run.usd, 0);
  assert.equal(state.costs.tickets["feat-a"]?.usd, 0);
  assert.deepEqual(state.costs.guards, { ticketBudgetUsd: 3, runBudgetUsd: 12 });
});
