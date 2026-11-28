import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { GuardConfig } from "agency-core";
import { BoardSessions } from "./sessions.js";
import { loadBoardState } from "./state.js";

const DEFAULT_PORT = 4317;
const DEFAULT_HOST = "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface BoardServerOptions {
  /** Repository the state and git graph are read from. Defaults to the git root containing cwd. */
  repoRoot?: string;
  /** Defaults to `.agency`, resolved against `repoRoot`. */
  stateDir?: string;
  /** Defaults to this package's `public/`. */
  staticDir?: string;
  /** Running OpenCode server for `/api/sessions`. Defaults to `OPENCODE_URL`, then 127.0.0.1:4096. */
  opencodeUrl?: string;
  /** Guard caps reported in `/api/state` cost fields; defaults to `DEFAULT_GUARDS`. */
  guards?: Partial<GuardConfig>;
}

export interface RunningBoard {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

/** Git root containing `startDir`; falls back to `startDir` outside a repository. */
export function resolveRepoRoot(startDir: string = process.cwd()): string {
  const directory = resolve(startDir);
  try {
    const root = execFileSync("git", ["-C", directory, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return root ? resolve(root) : directory;
  } catch {
    return directory;
  }
}

export function createBoardServer(options: BoardServerOptions = {}): Server {
  const repoRoot = options.repoRoot ? resolve(options.repoRoot) : resolveRepoRoot();
  const stateDir = options.stateDir ?? ".agency";
  const staticDir = resolve(options.staticDir ?? fileURLToPath(new URL("../public", import.meta.url)));
  const sessions = new BoardSessions({ baseUrl: options.opencodeUrl, directory: repoRoot });

  return createServer((request, response) => {
    handle(request, response, {
      repoRoot,
      stateDir,
      staticDir,
      sessions,
      opencodeUrl: options.opencodeUrl,
      guards: options.guards,
    }).catch((error: unknown) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : "request failed";
      sendJson(response, status, { error: message });
    });
  });
}

export async function startBoardServer(
  options: BoardServerOptions & { port?: number; host?: string } = {},
): Promise<RunningBoard> {
  const server = createBoardServer(options);
  const host = options.host ?? DEFAULT_HOST;
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(options.port ?? DEFAULT_PORT, host, () => {
      server.off("error", fail);
      ready();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    server,
    url: `http://${displayHost}:${port}`,
    close: () => new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done()))),
  };
}

interface HandlerContext {
  repoRoot: string;
  stateDir: string;
  staticDir: string;
  sessions: BoardSessions;
  opencodeUrl?: string;
  guards?: Partial<GuardConfig>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function handle(request: IncomingMessage, response: ServerResponse, context: HandlerContext): Promise<void> {
  const method = request.method ?? "GET";
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;

  if (pathname === "/api/state") {
    if (method !== "GET" && method !== "HEAD") {
      methodNotAllowed(response, "GET, HEAD");
      return;
    }
    const state = await loadBoardState({
      repoRoot: context.repoRoot,
      stateDir: context.stateDir,
      opencodeUrl: context.opencodeUrl,
      guards: context.guards,
    });
    sendJson(response, 200, state, method === "HEAD");
    return;
  }

  if (pathname === "/api/sessions") {
    await handleSessions(request, response, method, context.sessions);
    return;
  }
  if (pathname === "/api/sessions/events") {
    await handleSessionEvents(response, method, context.sessions);
    return;
  }
  const prompt = /^\/api\/sessions\/([^/]+)\/prompt$/.exec(pathname);
  if (prompt) {
    await handleSessionPrompt(request, response, method, context.sessions, prompt[1]);
    return;
  }
  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "not found" }, method === "HEAD");
    return;
  }

  if (method !== "GET" && method !== "HEAD") {
    methodNotAllowed(response, "GET, HEAD");
    return;
  }
  const file = await readStatic(context.staticDir, pathname);
  if (!file) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end(method === "HEAD" ? undefined : "not found");
    return;
  }
  response.writeHead(200, { "content-type": file.type });
  response.end(method === "HEAD" ? undefined : file.body);
}

async function handleSessions(
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  sessions: BoardSessions,
): Promise<void> {
  if (method === "GET" || method === "HEAD") {
    sendJson(response, 200, await sessions.list(), method === "HEAD");
    return;
  }
  if (method === "POST") {
    const body = await readJsonBody(request);
    const title = isRecord(body) ? body.title : undefined;
    if (title !== undefined && typeof title !== "string") {
      throw new HttpError(400, "title must be a string");
    }
    sendJson(response, 201, await sessions.create(title));
    return;
  }
  methodNotAllowed(response, "GET, HEAD, POST");
}

async function handleSessionPrompt(
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  sessions: BoardSessions,
  encodedSessionID: string,
): Promise<void> {
  if (method !== "POST") {
    methodNotAllowed(response, "POST");
    return;
  }
  const sessionID = decodePathSegment(encodedSessionID);
  const body = await readJsonBody(request);
  const text = isRecord(body) ? body.text : undefined;
  if (typeof text !== "string" || text.trim() === "") {
    throw new HttpError(400, "text is required");
  }
  await sessions.prompt(sessionID, text);
  response.writeHead(202);
  response.end();
}

async function handleSessionEvents(
  response: ServerResponse,
  method: string,
  sessions: BoardSessions,
): Promise<void> {
  if (method !== "GET" && method !== "HEAD") {
    methodNotAllowed(response, "GET, HEAD");
    return;
  }
  if (method === "HEAD") {
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
    response.end();
    return;
  }

  const abort = new AbortController();
  response.on("close", () => abort.abort());
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  try {
    for await (const event of sessions.events(abort.signal)) {
      response.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    response.end();
  }
}

function methodNotAllowed(response: ServerResponse, allow: string): void {
  response.writeHead(405, { allow });
  response.end();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodePathSegment(segment: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid session id");
  }
  if (decoded === "" || decoded.includes("/")) throw new HttpError(400, "invalid session id");
  return decoded;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid json");
  }
}

async function readStatic(staticDir: string, pathname: string): Promise<{ body: Buffer; type: string } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const file = resolve(staticDir, `.${relative}`);
  if (file !== staticDir && !file.startsWith(staticDir + sep)) return null;
  try {
    return { body: await readFile(file), type: CONTENT_TYPES[extname(file)] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown, headOnly = false): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(headOnly ? undefined : JSON.stringify(body));
}
