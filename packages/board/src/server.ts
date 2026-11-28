import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBoardState } from "./state.js";

const DEFAULT_PORT = 4317;
const DEFAULT_HOST = "127.0.0.1";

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
  /** Repository the state and git graph are read from. Defaults to cwd. */
  repoRoot?: string;
  /** Defaults to `.agency`, resolved against `repoRoot`. */
  stateDir?: string;
  /** Defaults to this package's `public/`. */
  staticDir?: string;
}

export interface RunningBoard {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

export function createBoardServer(options: BoardServerOptions = {}): Server {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const stateDir = options.stateDir ?? ".agency";
  const staticDir = resolve(options.staticDir ?? fileURLToPath(new URL("../public", import.meta.url)));

  return createServer((request, response) => {
    handle(request, response, { repoRoot, stateDir, staticDir }).catch((error: unknown) => {
      sendJson(response, 500, { error: error instanceof Error ? error.message : "state unavailable" });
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
}

async function handle(request: IncomingMessage, response: ServerResponse, context: HandlerContext): Promise<void> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD" });
    response.end();
    return;
  }
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;

  if (pathname === "/api/state") {
    const state = await loadBoardState({ repoRoot: context.repoRoot, stateDir: context.stateDir });
    sendJson(response, 200, state, method === "HEAD");
    return;
  }
  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "not found" }, method === "HEAD");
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
