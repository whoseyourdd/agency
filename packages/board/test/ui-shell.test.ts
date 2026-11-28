import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function publicFile(name: string): string {
  return readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
}

test("index mounts every dashboard widget", () => {
  const html = publicFile("index.html");
  for (const widget of ["git-graph", "tickets", "cost", "sessions"]) {
    assert.match(html, new RegExp(`data-widget="${widget}"`));
    assert.match(html, new RegExp(`id="${widget}"`));
  }
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/styles\.css">/);
  assert.match(html, /<noscript>/);
});

test("app polls /api/state and refreshes each widget", () => {
  const app = publicFile("app.js");
  assert.match(app, /fetchImpl\("\/api\/state"/);
  assert.match(app, /cache: "no-store"/);
  assert.match(app, /POLL_INTERVAL_MS = 3000/);
  assert.match(app, /setTimeout/);
  assert.match(app, /typeof document !== "undefined"/);
  for (const widget of ["git-graph", "tickets", "cost", "sessions"]) {
    assert.match(app, new RegExp(`\\./widgets/${widget}\\.js`));
  }
  assert.match(app, /\.mount\(/);
});

test("stylesheet carries the layout and accessibility baseline", () => {
  const css = publicFile("styles.css");
  assert.match(css, /grid-template-areas/);
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /prefers-color-scheme: dark/);
});

test("stylesheet defines compact, dark-first design tokens", () => {
  const css = publicFile("styles.css");
  const root = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(root, /--space-1:\s*4px/);
  assert.match(root, /--space-2:\s*8px/);
  assert.match(root, /--text-base:\s*13px/);
  assert.match(root, /--leading-tight/);
  assert.match(root, /--radius-md/);
  assert.match(root, /--bg:\s*#0[0-9a-f]{5}\b/i);
  for (const status of ["pending", "ready", "in-progress", "review", "done", "blocked", "cancelled"]) {
    assert.match(root, new RegExp(`--status-${status}:`));
  }
  assert.match(css, /@media \(prefers-color-scheme: light\)/);
});

test("dashboard uses a 12-column grid with a sticky top bar", () => {
  const html = publicFile("index.html");
  const css = publicFile("styles.css");
  assert.match(css, /grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /position:\s*sticky/);
  assert.match(html, /class="topbar"/);
  assert.match(html, /id="run-progress"/);
  assert.match(html, /id="board-clock"/);
});

test("panels collapse and keep the default open set", () => {
  const html = publicFile("index.html");
  const panels = new Map(
    [...html.matchAll(/<details class="panel panel--([a-z-]+)"([^>]*)>/g)].map((match) => [match[1], match[2]]),
  );
  assert.deepEqual([...panels.keys()].sort(), ["cost", "git", "sessions", "tickets"]);
  for (const name of ["tickets", "git"]) {
    assert.match(panels.get(name) ?? "", /\bopen\b/);
  }
  for (const name of ["sessions", "cost"]) {
    assert.doesNotMatch(panels.get(name) ?? "", /\bopen\b/);
  }
  for (const key of ["tickets", "git-graph", "sessions", "cost"]) {
    assert.match(html, new RegExp(`data-count="${key}"`));
  }
});

test("shell wires counters, run progress, and the board clock", () => {
  const app = publicFile("app.js");
  assert.match(app, /ticketProgress/);
  assert.match(app, /data-count=/);
  assert.match(app, /#run-progress-fill/);
  assert.match(app, /#board-clock/);
});
