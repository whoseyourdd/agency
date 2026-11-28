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
