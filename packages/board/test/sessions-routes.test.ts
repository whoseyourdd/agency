import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import type { Event, Session } from "@opencode-ai/sdk";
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

const SESSION: Session = {
  id: "s1",
  projectID: "p1",
  directory: "/repo",
  title: "Session one",
  version: "1.0.0",
  time: { created: 1, updated: 2 },
};

async function upstream(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  upstreamServers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function serve(opencodeUrl: string): Promise<{ base: string; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "agency-board-sessions-"));
  const board = await startBoardServer({
    repoRoot: root,
    staticDir: root,
    opencodeUrl,
    port: 0,
  });
  boards.push(board);
  return { base: `http://127.0.0.1:${new URL(board.url).port}`, root };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(response: import("node:http").ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

test("GET /api/sessions lists sessions for the board workspace", async () => {
  let requested: URL | undefined;
  const opencodeUrl = await upstream((request, response) => {
    requested = new URL(request.url ?? "/", "http://local");
    json(response, 200, [SESSION]);
  });
  const { base, root } = await serve(opencodeUrl);

  const response = await fetch(`${base}/api/sessions`);
  const sessions = (await response.json()) as Session[];

  assert.equal(response.status, 200);
  assert.deepEqual(sessions.map((session) => session.id), ["s1"]);
  assert.equal(requested?.pathname, "/session");
  assert.equal(requested?.searchParams.get("directory"), root);
});

test("POST /api/sessions creates a session with the posted title", async () => {
  let sent: unknown;
  const opencodeUrl = await upstream(async (request, response) => {
    sent = await readJson(request);
    json(response, 200, SESSION);
  });
  const { base } = await serve(opencodeUrl);

  const response = await fetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Session one" }),
  });
  const session = (await response.json()) as Session;

  assert.equal(response.status, 201);
  assert.equal(session.id, "s1");
  assert.deepEqual(sent, { title: "Session one" });
});

test("POST /api/sessions/:id/prompt forwards text and returns 202", async () => {
  let requested: URL | undefined;
  let sent: unknown;
  const opencodeUrl = await upstream(async (request, response) => {
    requested = new URL(request.url ?? "/", "http://local");
    sent = await readJson(request);
    response.writeHead(204);
    response.end();
  });
  const { base } = await serve(opencodeUrl);

  const response = await fetch(`${base}/api/sessions/s1/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "what changed?" }),
  });

  assert.equal(response.status, 202);
  assert.equal(requested?.pathname, "/session/s1/prompt_async");
  assert.deepEqual(sent, { parts: [{ type: "text", text: "what changed?" }] });
});

test("session routes reject invalid bodies before calling OpenCode", async () => {
  let upstreamCalls = 0;
  const opencodeUrl = await upstream((_request, response) => {
    upstreamCalls += 1;
    json(response, 200, SESSION);
  });
  const { base } = await serve(opencodeUrl);

  const missingText = await fetch(`${base}/api/sessions/s1/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const badTitle = await fetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: 42 }),
  });
  const invalidJson = await fetch(`${base}/api/sessions/s1/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });

  assert.equal(missingText.status, 400);
  assert.equal(badTitle.status, 400);
  assert.equal(invalidJson.status, 400);
  assert.equal(upstreamCalls, 0);
});

test("GET /api/sessions/events streams OpenCode events as server-sent events", async () => {
  const event: Event = { type: "session.idle", properties: { sessionID: "s1" } };
  const opencodeUrl = await upstream((request, response) => {
    assert.equal(new URL(request.url ?? "/", "http://local").pathname, "/event");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify(event)}\n\n`);
  });
  const { base } = await serve(opencodeUrl);

  const response = await fetch(`${base}/api/sessions/events`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.match(body, /^data: /);
  assert.deepEqual(JSON.parse(body.slice("data: ".length).trim()), event);
});

test("unknown session routes and methods return 404 and 405", async () => {
  const opencodeUrl = await upstream((_request, response) => json(response, 200, []));
  const { base } = await serve(opencodeUrl);

  assert.equal((await fetch(`${base}/api/sessions/s1/unknown`)).status, 404);
  assert.equal((await fetch(`${base}/api/sessions`, { method: "DELETE" })).status, 405);
});
