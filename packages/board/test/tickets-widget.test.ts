import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadBoardState } from "../src/state.js";

const widget = (await import(new URL("../public/widgets/tickets.js", import.meta.url).href)) as {
  mount: (
    element: { innerHTML: string; ownerDocument?: unknown; closest?: () => unknown },
    state: { tickets?: unknown[] },
  ) => void;
  filterTickets: (
    tickets: Array<{ id: string; status: string; deps?: string[] }>,
    filter?: string,
  ) => Array<{ id: string }>;
  ticketCompletion: (tickets: Array<{ status: string }>) => {
    done: number;
    total: number;
    percent: number;
  };
};

const STATUSES = ["pending", "ready", "in_progress", "review", "blocked", "done", "cancelled"];

function ticket(id: string, status: string, title = `Ticket ${id}`) {
  return { id, title, status };
}

function render(state: { tickets?: unknown[] }): string {
  const element = { innerHTML: "" };
  widget.mount(element, state);
  return element.innerHTML;
}

function column(html: string, status: string): string {
  const start = html.indexOf(`<section class="ticket-board__column" data-column="${status}"`);
  if (start === -1) return "";
  const end = html.indexOf("</section>", start);
  return html.slice(start, end);
}

test("state exposes ticket weight, defaulting to zero", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "agency-board-weight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".agency"), { recursive: true });
  writeFileSync(
    join(root, ".agency", "tickets.yaml"),
    `version: 1
tickets:
  - id: feat-heavy
    title: Heavy
    status: ready
    deps: []
    scope: []
    acceptance: []
    weight: 7
  - id: feat-plain
    title: Plain
    status: ready
    deps: []
    scope: []
    acceptance: []
attempts: []
`,
  );

  const state = await loadBoardState({ repoRoot: root, opencodeUrl: "http://127.0.0.1:1" });
  const byId = new Map(state.tickets.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("feat-heavy")?.weight, 7);
  assert.equal(byId.get("feat-plain")?.weight, 0);
});

test("renders one column per ticket status", () => {
  const html = render({ tickets: [ticket("feat-a", "ready")] });

  for (const status of STATUSES) assert.notEqual(column(html, status), "", `missing ${status} column`);
});

test("places each ticket in its status column and counts it", () => {
  const html = render({
    tickets: [ticket("feat-a", "ready"), ticket("feat-b", "ready"), ticket("fix-c", "done")],
  });

  assert.match(column(html, "ready"), /data-ticket="feat-a"/);
  assert.match(column(html, "ready"), /data-ticket="feat-b"/);
  assert.doesNotMatch(column(html, "ready"), /data-ticket="fix-c"/);
  assert.match(column(html, "done"), /data-ticket="fix-c"/);
  assert.match(column(html, "ready"), /Ready<\/span><span class="mono">2<\/span>/);
});

test("computes the progress bar from non-cancelled tickets", () => {
  const html = render({
    tickets: [
      ticket("feat-a", "done"),
      ticket("feat-b", "done"),
      ticket("feat-c", "ready"),
      ticket("feat-d", "cancelled"),
    ],
  });

  assert.match(html, /aria-valuenow="67"/);
  assert.match(html, /style="width: 67%"/);
  assert.match(html, /67%<\/span> done · 2\/3/);
});

test("counts only done as progress and handles all cancelled", () => {
  const html = render({ tickets: [ticket("feat-a", "cancelled")] });

  assert.match(html, /aria-valuenow="0"/);
  assert.match(html, /0\/0/);
});

test("escapes ticket ids and titles", () => {
  const html = render({
    tickets: [ticket('feat-"><script>alert(1)</script>', "ready", "<b>unsafe</b>")],
  });

  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>unsafe<\/b>/);
  assert.match(html, /&lt;b&gt;unsafe&lt;\/b&gt;/);
});

test("handles empty and missing ticket state", () => {
  assert.match(render({ tickets: [] }), /No tickets yet/);
  assert.match(render({}), /No tickets yet/);
});

test("sorts each column by weight, keeps ties stable, and chips only non-zero weight", () => {
  const html = render({
    tickets: [
      { id: "feat-low", title: "Low", status: "ready", weight: 0 },
      { id: "feat-tie-a", title: "Tie A", status: "ready", weight: 2 },
      { id: "feat-high", title: "High", status: "ready", weight: 5 },
      { id: "feat-none", title: "None", status: "ready" },
      { id: "feat-tie-b", title: "Tie B", status: "ready", weight: 2 },
    ],
  });

  const ready = column(html, "ready");
  const positions = ["feat-high", "feat-tie-a", "feat-tie-b", "feat-low", "feat-none"].map((id) =>
    ready.indexOf(`data-ticket="${id}"`),
  );
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.match(ready, />w5</);
  assert.match(ready, />w2</);
  assert.doesNotMatch(ready, />w0</);
});

test("renders done and cancelled tickets as collapsed single lines", () => {
  const html = render({
    tickets: [
      { id: "feat-done", status: "done", title: 'Ship "it"', scope: ["a.ts"], acceptance: ["npm test"] },
      { id: "feat-gone", status: "cancelled", title: "Gone", scope: [], acceptance: [] },
    ],
  });

  assert.match(column(html, "done"), /ticket-board__card--collapsed/);
  assert.match(column(html, "done"), /title="Ship &quot;it&quot;"/);
  assert.match(column(html, "done"), /\u2713/);
  assert.match(column(html, "done"), /<span class="mono">1<\/span>/);
  assert.match(column(html, "cancelled"), /\u2715/);
  assert.doesNotMatch(column(html, "done"), /ticket-board__chip/);
});

test("renders active ticket rows with capped scope chips and acceptance count", () => {
  const html = render({
    tickets: [
      {
        id: "feat-live",
        status: "ready",
        title: "Live",
        scope: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"],
        acceptance: ["one", "two"],
      },
    ],
  });

  const ready = column(html, "ready");
  assert.match(ready, /a\.ts<\/span>/);
  assert.match(ready, /c\.ts<\/span>/);
  assert.doesNotMatch(ready, /d\.ts/);
  assert.match(ready, />\+2<\/span>/);
  assert.match(ready, /2 cmds/);
});

test("filters by ticket prefix client-side", () => {
  const tickets = [
    ticket("feat-a", "ready"),
    ticket("fix-b", "ready"),
    ticket("chore-c", "done"),
  ];

  assert.deepEqual(
    widget.filterTickets(tickets, "fix").map((entry) => entry.id),
    ["fix-b"],
  );
  assert.deepEqual(
    widget.filterTickets(tickets, "all").map((entry) => entry.id),
    ["feat-a", "fix-b", "chore-c"],
  );
});

test("current run keeps non-terminal tickets and their dependency closure", () => {
  const tickets = [
    { id: "feat-a", title: "A", status: "in_progress", deps: ["feat-b"] },
    { id: "feat-b", title: "B", status: "done", deps: ["feat-c"] },
    { id: "feat-c", title: "C", status: "done", deps: [] },
    { id: "feat-d", title: "D", status: "done", deps: [] },
    { id: "feat-e", title: "E", status: "cancelled", deps: ["feat-d"] },
  ];

  assert.deepEqual(
    widget.filterTickets(tickets, "current").map((entry) => entry.id),
    ["feat-a", "feat-b", "feat-c"],
  );
});

test("filters the rendered columns and the progress of the filtered set", () => {
  const element = {
    innerHTML: "",
    closest: () => ({ querySelector: () => select("feat") }),
  };
  widget.mount(element, {
    tickets: [ticket("feat-a", "done"), ticket("feat-b", "ready"), ticket("fix-c", "done")],
  });

  assert.match(column(element.innerHTML, "done"), /data-ticket="feat-a"/);
  assert.doesNotMatch(column(element.innerHTML, "done"), /data-ticket="fix-c"/);
  assert.match(column(element.innerHTML, "ready"), /data-ticket="feat-b"/);
  assert.match(element.innerHTML, /50%<\/span> done · 1\/2/);
});

test("paints the sticky top-bar progress from the filtered set", () => {
  const bars: Record<string, any> = {
    "#run-progress": { attributes: {}, setAttribute(name: string, value: string) { this.attributes[name] = value; } },
    "#run-progress-fill": { style: {} },
    "#run-progress-label": { textContent: "" },
  };
  const element = {
    innerHTML: "",
    ownerDocument: { querySelector: (selector: string) => bars[selector] ?? null },
    closest: () => ({ querySelector: () => select("current") }),
  };
  widget.mount(element, {
    tickets: [
      { id: "feat-a", title: "A", status: "done", deps: [] },
      { id: "feat-b", title: "B", status: "ready", deps: ["feat-a"] },
      { id: "feat-c", title: "C", status: "cancelled", deps: [] },
    ],
  });

  assert.equal(bars["#run-progress"].attributes["aria-valuenow"], "50");
  assert.equal(bars["#run-progress-fill"].style.width, "50%");
  assert.equal(bars["#run-progress-label"].textContent, "1/2 tickets");
});

function select(value: string) {
  return { value, dataset: {} as Record<string, string>, addEventListener() {} };
}
