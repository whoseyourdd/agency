// Widget contract: each module exports mount(element, state). Missing modules show a placeholder.
const POLL_INTERVAL_MS = 3000;

const WIDGETS = [
  { id: "git-graph", module: "./widgets/git-graph.js" },
  { id: "tickets", module: "./widgets/tickets.js" },
  { id: "cost", module: "./widgets/cost.js" },
  { id: "sessions", module: "./widgets/sessions.js" },
];

const loaded = new Map();

async function widgetFor(widget) {
  if (!loaded.has(widget.id)) {
    try {
      loaded.set(widget.id, await import(widget.module));
    } catch {
      loaded.set(widget.id, null);
    }
  }
  return loaded.get(widget.id);
}

export async function fetchState(fetchImpl = fetch) {
  const response = await fetchImpl("/api/state", { cache: "no-store" });
  if (!response.ok) throw new Error(`state request failed (${response.status})`);
  return response.json();
}

export function countTickets(tickets = []) {
  const counts = { total: tickets.length };
  for (const ticket of tickets) counts[ticket.status] = (counts[ticket.status] ?? 0) + 1;
  return counts;
}

// Cancelled tickets leave the plan, so they do not hold completion below 100%.
export function ticketProgress(tickets = []) {
  const active = tickets.filter((ticket) => ticket.status !== "cancelled");
  const done = active.filter((ticket) => ticket.status === "done").length;
  return {
    done,
    total: active.length,
    percent: active.length === 0 ? 0 : Math.round((done / active.length) * 100),
  };
}

function summarize(state) {
  const counts = countTickets(state.tickets);
  return [
    `${counts.total} ticket${counts.total === 1 ? "" : "s"}`,
    `${counts.in_progress ?? 0} running`,
    `${counts.blocked ?? 0} blocked`,
    `${counts.done ?? 0} done`,
  ].join(" · ");
}

function setStatus(root, state, text) {
  const status = root.querySelector("#board-status");
  if (!status) return;
  status.dataset.state = state;
  status.textContent = text;
}

function setError(root, message) {
  const banner = root.querySelector("#board-error");
  if (!banner) return;
  banner.hidden = message === undefined;
  banner.textContent = message ?? "";
}

function setCount(root, key, value) {
  const slot = root.querySelector(`[data-count="${key}"]`);
  if (slot) slot.textContent = String(value);
}

function paidTicketCount(costs) {
  if (!costs || typeof costs !== "object") return 0;
  const tickets = costs.tickets;
  if (!tickets || typeof tickets !== "object") return 0;
  return Object.values(tickets).filter((usage) => Number(usage?.usd) > 0).length;
}

function paintRunProgress(root, tickets) {
  const progress = ticketProgress(tickets);
  const bar = root.querySelector("#run-progress");
  const fill = root.querySelector("#run-progress-fill");
  const label = root.querySelector("#run-progress-label");
  if (bar) bar.setAttribute("aria-valuenow", String(progress.percent));
  if (fill) fill.style.width = `${progress.percent}%`;
  if (label) label.textContent = `${progress.percent}%`;
}

export function paintClock(root = document, now = new Date()) {
  const clock = root.querySelector("#board-clock");
  if (clock) clock.textContent = now.toLocaleTimeString();
}

export async function renderState(state, root = document) {
  const summary = root.querySelector("#board-summary");
  if (summary) summary.textContent = summarize(state);

  const tickets = Array.isArray(state?.tickets) ? state.tickets : [];
  paintRunProgress(root, tickets);
  setCount(root, "tickets", tickets.length);
  setCount(root, "git-graph", Array.isArray(state?.gitGraph) ? state.gitGraph.length : 0);
  setCount(root, "cost", paidTicketCount(state?.costs));

  await Promise.all(
    WIDGETS.map(async (widget) => {
      const element = root.querySelector(`[data-widget="${widget.id}"]`);
      if (!element) return;
      const module = await widgetFor(widget);
      if (!module?.mount) {
        element.dataset.empty = "true";
        element.textContent = "Widget not installed yet.";
        return;
      }
      delete element.dataset.empty;
      try {
        module.mount(element, state);
      } catch {
        element.dataset.empty = "true";
        element.textContent = "Widget failed to render.";
      }
    }),
  );
}

async function tick() {
  try {
    const state = await fetchState();
    await renderState(state);
    const updated = new Date(state.generatedAt).toLocaleTimeString();
    setStatus(document, "live", `Live · ${updated}`);
    setError(document, undefined);
  } catch (error) {
    setStatus(document, "offline", "Offline");
    setError(document, `State unavailable: ${error instanceof Error ? error.message : "unknown error"}`);
  } finally {
    setTimeout(tick, POLL_INTERVAL_MS);
  }
}

if (typeof document !== "undefined") {
  paintClock(document);
  setInterval(() => paintClock(document), 1000);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void tick(), { once: true });
  } else {
    void tick();
  }
}
