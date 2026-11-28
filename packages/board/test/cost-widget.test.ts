import assert from "node:assert/strict";
import { test } from "node:test";

const widget = (await import(new URL("../public/widgets/cost.js", import.meta.url).href)) as {
  mount: (element: { innerHTML: string }, state: { costs?: unknown }) => void;
  formatUsd: (usd: unknown) => string;
  formatTokens: (tokens: unknown) => string;
};

interface Costs {
  available: boolean;
  tickets: Record<string, { usd: number; tokens: number }>;
  run: { usd: number; tokens: number };
  guards: { ticketBudgetUsd: number; runBudgetUsd: number };
  error?: string;
}

function costs(patch: Partial<Costs> = {}): Costs {
  return {
    available: true,
    tickets: {},
    run: { usd: 0, tokens: 0 },
    guards: { ticketBudgetUsd: 5, runBudgetUsd: 25 },
    ...patch,
  };
}

function render(state: { costs?: unknown }): string {
  const element = { innerHTML: "" };
  widget.mount(element, state);
  return element.innerHTML;
}

test("formats USD and token counts for the panel", () => {
  assert.equal(widget.formatUsd(1.5), "$1.50");
  assert.equal(widget.formatUsd(0.25), "$0.25");
  assert.equal(widget.formatUsd(0.0042), "$0.0042");
  assert.equal(widget.formatUsd(Number.NaN), "$0.00");

  assert.equal(widget.formatTokens(0), "0 tok");
  assert.equal(widget.formatTokens(999), "999 tok");
  assert.equal(widget.formatTokens(1_500), "1.5k tok");
  assert.equal(widget.formatTokens(25_000), "25k tok");
  assert.equal(widget.formatTokens(1_250_000), "1.3M tok");
});

test("shows run spend against the guard caps", () => {
  const html = render({
    costs: costs({ run: { usd: 1.25, tokens: 150_000 } }),
  });

  assert.match(html, /\$1\.25/);
  assert.match(html, /\$25\.00/);
  assert.match(html, /150k tok/);
  assert.match(html, /ticket cap \$5\.00/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="5"/);
  assert.match(html, /style="width: 5%"/);
});

test("lists only spent tickets, highest first, and marks over-budget rows", () => {
  const html = render({
    costs: costs({
      tickets: {
        "feat-a": { usd: 2, tokens: 200_000 },
        "feat-b": { usd: 0, tokens: 0 },
        "feat-c": { usd: 6, tokens: 500_000 },
      },
      run: { usd: 8, tokens: 700_000 },
    }),
  });

  assert.match(html, /data-ticket="feat-c"/);
  assert.match(html, /data-ticket="feat-a"/);
  assert.doesNotMatch(html, /data-ticket="feat-b"/);
  assert.ok(html.indexOf("feat-c") < html.indexOf("feat-a"));
  assert.match(html, /data-over="true"[^>]*data-ticket="feat-c"/);
  assert.match(html, /data-over="false"[^>]*data-ticket="feat-a"/);
  assert.match(html, /\$6\.00/);
  assert.match(html, /500k tok/);
});

test("caps an over-budget run bar at 100 percent and flags it", () => {
  const html = render({
    costs: costs({ run: { usd: 30, tokens: 1_000_000 } }),
  });

  assert.match(html, /data-over="true"/);
  assert.match(html, /aria-valuenow="100"/);
  assert.match(html, /style="width: 100%"/);
  assert.match(html, /\$30\.00/);
  assert.match(html, /1M tok/);
});

test("escapes ticket ids and explains when costs are unavailable", () => {
  const escaped = render({
    costs: costs({
      tickets: { '<img src=x onerror="alert(1)">': { usd: 1, tokens: 1 } },
      run: { usd: 1, tokens: 1 },
    }),
  });
  assert.doesNotMatch(escaped, /<img src=x/);
  assert.match(escaped, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

  const unavailable = render({
    costs: costs({ available: false, error: "connect ECONNREFUSED <local>" }),
  });
  assert.match(unavailable, /Cost unavailable/);
  assert.match(unavailable, /ECONNREFUSED &lt;local&gt;/);
});

test("handles a state without cost fields", () => {
  assert.match(render({}), /Cost data unavailable/);
  assert.match(render({ costs: null }), /Cost data unavailable/);
  assert.match(render({ costs: costs() }), /No spend yet/);
});
