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

export async function renderState(state, root = document) {
  const summary = root.querySelector("#board-summary");
  if (summary) summary.textContent = summarize(state);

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
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void tick(), { once: true });
  } else {
    void tick();
  }
}
