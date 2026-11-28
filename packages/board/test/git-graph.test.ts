import assert from "node:assert/strict";
import { test } from "node:test";

const widget = (await import(new URL("../public/widgets/git-graph.js", import.meta.url).href)) as {
  mount: (element: { innerHTML: string }, state: { gitGraph?: unknown[] }) => void;
};

function commit(index: number, patch: Record<string, unknown> = {}) {
  return {
    hash: `hash-${index}`,
    shortHash: `h${index}`,
    subject: `feat: commit ${index}`,
    parents: ["parent"],
    refs: [],
    date: "2026-01-01T00:00:00Z",
    ...patch,
  };
}

function render(state: { gitGraph?: unknown[] }): string {
  const element = { innerHTML: "" };
  widget.mount(element, state);
  return element.innerHTML;
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

test("renders an SVG ladder with one node per commit", () => {
  const html = render({ gitGraph: [commit(0), commit(1)] });

  assert.match(html, /<svg class="git-graph"/);
  assert.equal(occurrences(html, 'class="git-graph__node'), 2);
  assert.match(html, /h0/);
  assert.match(html, /feat: commit 1/);
  assert.match(html, /git-graph__rail/);
});

test("marks merge commits", () => {
  const html = render({ gitGraph: [commit(0, { parents: ["a", "b"] })] });

  assert.match(html, /git-graph__node git-graph__node--merge/);
});

test("escapes commit subjects", () => {
  const html = render({ gitGraph: [commit(0, { subject: "<script>alert(1)</script>" })] });

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("shows branch refs without the HEAD prefix", () => {
  const html = render({ gitGraph: [commit(0, { refs: ["HEAD -> main", "origin/main"] })] });

  assert.match(html, />main origin\/main</);
  assert.doesNotMatch(html, /HEAD -&gt;/);
});

test("handles empty and missing git history", () => {
  assert.match(render({ gitGraph: [] }), /No commits yet/);
  assert.match(render({}), /No commits yet/);
});

test("caps long histories at the most recent commits", () => {
  const commits = Array.from({ length: 50 }, (_, index) => commit(index));
  const html = render({ gitGraph: commits });

  assert.equal(occurrences(html, 'class="git-graph__node'), 40);
  assert.doesNotMatch(html, /feat: commit 45/);
});
