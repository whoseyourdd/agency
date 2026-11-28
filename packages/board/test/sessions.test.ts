import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import type { Event, Session } from "@opencode-ai/sdk";
import { BoardSessions } from "../src/sessions.js";

const SESSION: Session = {
  id: "s1",
  projectID: "p1",
  directory: "/repo",
  title: "Session one",
  version: "1.0.0",
  time: { created: 1, updated: 2 },
};

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((closed) => {
          server.close(() => closed());
          server.closeAllConnections();
        }),
    ),
  );
});

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(response: import("node:http").ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

test("list returns sessions for the board directory", async () => {
  let requested: URL | undefined;
  const baseUrl = await serve((request, response) => {
    requested = new URL(request.url ?? "/", "http://local");
    json(response, [SESSION]);
  });

  const sessions = await new BoardSessions({ baseUrl, directory: "/repo" }).list();

  assert.deepEqual(sessions.map((session) => session.id), ["s1"]);
  assert.equal(requested?.pathname, "/session");
  assert.equal(requested?.searchParams.get("directory"), "/repo");
});

test("create posts the title and returns the new session", async () => {
  let sent: unknown;
  const baseUrl = await serve(async (request, response) => {
    sent = await readJson(request);
    json(response, SESSION);
  });

  const session = await new BoardSessions({ baseUrl }).create("Session one");

  assert.equal(session.id, "s1");
  assert.deepEqual(sent, { title: "Session one" });
});

test("prompt sends the text without waiting for the reply", async () => {
  let requested: URL | undefined;
  let sent: unknown;
  const baseUrl = await serve(async (request, response) => {
    requested = new URL(request.url ?? "/", "http://local");
    sent = await readJson(request);
    response.writeHead(204);
    response.end();
  });

  await new BoardSessions({ baseUrl }).prompt("s1", "what changed?");

  assert.equal(requested?.pathname, "/session/s1/prompt_async");
  assert.deepEqual(sent, { parts: [{ type: "text", text: "what changed?" }] });
});

test("events yields the opencode event stream", async () => {
  const event: Event = { type: "session.idle", properties: { sessionID: "s1" } };
  const baseUrl = await serve((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify(event)}\n\n`);
  });

  const seen: Event[] = [];
  const stop = new AbortController();
  for await (const received of new BoardSessions({ baseUrl }).events(stop.signal)) {
    seen.push(received);
    stop.abort();
  }

  assert.deepEqual(seen, [event]);
});
