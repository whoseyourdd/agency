import assert from "node:assert/strict";
import { test } from "node:test";

const widget = (await import(new URL("../public/widgets/tickets.js", import.meta.url).href)) as {
  mount: (element: { innerHTML: string }, state: { tickets?: unknown[] }) => void;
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
