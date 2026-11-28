import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadBoardState } from "../src/state.js";

const widget = (await import(new URL("../public/widgets/git-graph.js", import.meta.url).href)) as {
  mount: (
    element: { innerHTML: string },
    state: { gitGraph?: unknown[]; gitGraphTotal?: number; tickets?: unknown[] },
  ) => void;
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

function render(state: {
  gitGraph?: unknown[];
  gitGraphTotal?: number;
  tickets?: unknown[];
}): string {
  const element = { innerHTML: "" };
  widget.mount(element, state);
  return element.innerHTML;
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

function tickets(...ids: string[]) {
  return ids.map((id) => ({ id }));
}

test("renders an SVG ladder with one node per commit", () => {
  const html = render({ gitGraph: [commit(0), commit(1)] });

  assert.match(html, /<svg class="git-graph"/);
  assert.equal(occurrences(html, 'class="git-graph__node'), 2);
  assert.match(html, /git-graph__rail/);
  // Commits outside the current run are muted dots without labels.
  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--old"'), 2);
  assert.doesNotMatch(html, /feat: commit 1/);
});

test("marks merge commits as compact diamonds", () => {
  const html = render({ gitGraph: [commit(0, { parents: ["a", "b"] })] });

  assert.match(html, /<rect class="git-graph__node git-graph__node--merge"/);
});

test("escapes current run labels", () => {
  const html = render({
    gitGraph: [commit(0, { subject: "<script>alert(1)</script> (feat-x)" })],
    tickets: tickets("feat-x"),
  });

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("shows branch refs without the HEAD prefix", () => {
  const html = render({
    gitGraph: [
      commit(0, { subject: "feat: work (feat-x)", refs: ["HEAD -> main", "origin/main"] }),
    ],
    tickets: tickets("feat-x"),
  });

  assert.match(html, />main origin\/main</);
  assert.doesNotMatch(html, /HEAD -&gt;/);
});

test("handles empty and missing git history", () => {
  assert.match(render({ gitGraph: [] }), /No commits yet/);
  assert.match(render({}), /No commits yet/);
});

test("caps long histories at the most recent 25 commits", () => {
  const commits = Array.from({ length: 50 }, (_, index) => commit(index));
  const html = render({ gitGraph: commits, gitGraphTotal: 50 });

  assert.equal(occurrences(html, 'class="git-graph__node'), 25);
  assert.match(html, /Showing latest 25 of 50 commits/);
  assert.doesNotMatch(html, /feat: commit 30/);
});

test("omits the footer when every commit is shown", () => {
  const commits = Array.from({ length: 25 }, (_, index) => commit(index));
  const html = render({ gitGraph: commits, gitGraphTotal: 25 });

  assert.equal(occurrences(html, 'class="git-graph__node'), 25);
  assert.doesNotMatch(html, /Showing latest/);
});

test("focuses the current run: filled labeled nodes, muted dots elsewhere", () => {
  const html = render({
    gitGraph: [
      commit(0, { subject: "feat: add run focus (feat-a)" }),
      commit(1, { subject: "fix: crash on empty (fix-b)" }),
      commit(2, { subject: "chore: tidy scripts" }),
      commit(3, { subject: "docs: readme (docs-old)" }),
    ],
    tickets: tickets("feat-a", "fix-b"),
  });

  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--feat"'), 1);
  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--fix"'), 1);
  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--old"'), 2);
  assert.match(html, /feat: add run focus/);
  assert.match(html, /fix: crash on empty/);
  assert.doesNotMatch(html, /chore: tidy scripts/);
  assert.doesNotMatch(html, /docs: readme/);
});

test("colors current run nodes by ticket prefix", () => {
  const html = render({
    gitGraph: [
      commit(0, { subject: "chore: scripts (chore-a)" }),
      commit(1, { subject: "docs: guide (docs-b)" }),
      commit(2, { subject: "refactor: split (refactor-c)" }),
    ],
    tickets: tickets("chore-a", "docs-b", "refactor-c"),
  });

  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--chore"'), 1);
  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--docs"'), 1);
  assert.equal(occurrences(html, 'class="git-graph__node git-graph__node--refactor"'), 1);
});

function gitRepo(count: number): string {
  const root = mkdtempSync(join(tmpdir(), "agency-git-graph-"));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  for (let index = 0; index < count; index += 1) {
    const date = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        `feat: commit ${index} (feat-t${index})`,
      ],
      { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
    );
  }
  return root;
}

test("server state caps the git graph at the 25 most recent commits", async () => {
  const repoRoot = gitRepo(30);
  const state = await loadBoardState({ repoRoot, opencodeUrl: "http://127.0.0.1:1" });

  assert.equal(state.gitGraph.length, 25);
  assert.equal(state.gitGraphTotal, 30);
  assert.equal(state.gitGraph[0]?.subject, "feat: commit 29 (feat-t29)");
  assert.equal(state.gitGraph[24]?.subject, "feat: commit 5 (feat-t5)");
  assert.deepEqual(Object.keys(state.gitGraph[0] ?? {}).sort(), [
    "date",
    "hash",
    "parents",
    "refs",
    "shortHash",
    "subject",
  ]);
});
