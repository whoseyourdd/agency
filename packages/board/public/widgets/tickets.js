const COLUMNS = [
  { status: "pending", label: "Pending" },
  { status: "ready", label: "Ready" },
  { status: "in_progress", label: "In progress" },
  { status: "review", label: "Review" },
  { status: "blocked", label: "Blocked" },
  { status: "done", label: "Done" },
  { status: "cancelled", label: "Cancelled" },
];

const PREFIXES = ["feat", "fix", "chore", "docs", "refactor"];
const COLLAPSED = new Set(["done", "cancelled"]);
const TERMINAL = new Set(["done", "cancelled"]);

const STYLES = `
.ticket-board { display: flex; flex-direction: column; gap: 10px; }
.ticket-board__progress { display: flex; align-items: center; gap: 10px; }
.ticket-board__progress .progress { flex: 1; }
.ticket-board__progress-label { margin: 0; white-space: nowrap; }
.ticket-board__columns { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(140px, 1fr); gap: 8px; align-items: start; overflow-x: auto; padding-bottom: 2px; }
.ticket-board__column { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ticket-board__heading { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; margin: 0; padding-bottom: 4px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.ticket-board__list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
.ticket-board__card { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border: 1px solid var(--line); border-left: 3px solid var(--muted); border-radius: 5px; background: var(--bg); }
.ticket-board__id { color: var(--muted); overflow-wrap: anywhere; }
.ticket-board__title { overflow-wrap: anywhere; }
.ticket-board__card--collapsed { flex-direction: row; align-items: baseline; gap: 6px; padding: 2px 6px; border-left-width: 2px; }
.ticket-board__card--collapsed .ticket-board__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ticket-board__mark { flex: none; font-family: var(--font-mono); }
.ticket-board__meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; }
.ticket-board__chips { display: flex; flex-wrap: wrap; gap: 3px; min-width: 0; }
.ticket-board__chip { max-width: 100%; overflow: hidden; padding: 0 4px; border: 1px solid var(--line-soft); border-radius: var(--radius-pill); color: var(--muted); font-family: var(--font-mono); font-size: var(--text-xs); line-height: 1.6; text-overflow: ellipsis; white-space: nowrap; }
.ticket-board__acceptance { margin-left: auto; color: var(--muted); white-space: nowrap; }
.ticket-board__column[data-column="pending"] .ticket-board__card { border-left-color: var(--status-pending); }
.ticket-board__column[data-column="ready"] .ticket-board__card { border-left-color: var(--status-ready); }
.ticket-board__column[data-column="in_progress"] .ticket-board__card { border-left-color: var(--status-in-progress); }
.ticket-board__column[data-column="review"] .ticket-board__card { border-left-color: var(--status-review); }
.ticket-board__column[data-column="blocked"] .ticket-board__card { border-left-color: var(--status-blocked); }
.ticket-board__column[data-column="done"] .ticket-board__card { border-left-color: var(--status-done); }
.ticket-board__column[data-column="cancelled"] .ticket-board__card { border-left-color: var(--status-cancelled); }
.ticket-board__column[data-column="pending"] .ticket-board__heading { color: var(--status-pending); }
.ticket-board__column[data-column="ready"] .ticket-board__heading { color: var(--status-ready); }
.ticket-board__column[data-column="in_progress"] .ticket-board__heading { color: var(--status-in-progress); }
.ticket-board__column[data-column="review"] .ticket-board__heading { color: var(--status-review); }
.ticket-board__column[data-column="blocked"] .ticket-board__heading { color: var(--status-blocked); }
.ticket-board__column[data-column="done"] .ticket-board__heading { color: var(--status-done); }
.ticket-board__column[data-column="cancelled"] .ticket-board__heading { color: var(--status-cancelled); }
.ticket-board__column[data-column="done"] .ticket-board__mark { color: var(--status-done); }
.ticket-board__column[data-column="cancelled"] .ticket-board__mark { color: var(--status-cancelled); }
`;

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

function normalizedId(ticket) {
  return String(ticket.id ?? "").replace(/^\//, "");
}

function matchesPrefix(ticket, prefix) {
  return normalizedId(ticket).startsWith(`${prefix}-`);
}

/** Client-side filter over the polled state: all, a ticket prefix, or the current run. */
export function filterTickets(tickets, filter = "all") {
  if (filter === "current") {
    const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
    const keep = new Set();
    const queue = tickets.filter((ticket) => !TERMINAL.has(ticket.status));
    for (const ticket of queue) keep.add(ticket.id);
    while (queue.length > 0) {
      const ticket = queue.pop();
      for (const depId of Array.isArray(ticket.deps) ? ticket.deps : []) {
        const dep = byId.get(depId);
        if (!dep || keep.has(dep.id)) continue;
        keep.add(dep.id);
        queue.push(dep);
      }
    }
    return tickets.filter((ticket) => keep.has(ticket.id));
  }
  if (PREFIXES.includes(filter)) return tickets.filter((ticket) => matchesPrefix(ticket, filter));
  return tickets;
}

/** Progress counts cancelled tickets out, as they leave the plan. */
export function ticketCompletion(tickets) {
  const active = tickets.filter((ticket) => ticket.status !== "cancelled");
  const done = active.filter((ticket) => ticket.status === "done").length;
  return {
    done,
    total: active.length,
    percent: active.length === 0 ? 0 : Math.round((done / active.length) * 100),
  };
}

function scopeChips(scope) {
  if (!Array.isArray(scope) || scope.length === 0) return "";
  const shown = scope.slice(0, 3).map((item) => `<span class="ticket-board__chip">${escapeHtml(item)}</span>`);
  const hidden = scope.length - 3;
  if (hidden > 0) shown.push(`<span class="ticket-board__chip">+${hidden}</span>`);
  return `<span class="ticket-board__chips">${shown.join("")}</span>`;
}

function acceptanceCount(acceptance) {
  const count = Array.isArray(acceptance) ? acceptance.length : 0;
  return `<span class="mono ticket-board__acceptance">${count} cmd${count === 1 ? "" : "s"}</span>`;
}

function weightChip(ticket) {
  const weight = Number(ticket.weight ?? 0);
  if (!Number.isFinite(weight) || weight === 0) return "";
  return `<span class="ticket-board__chip">w${weight}</span>`;
}

function card(ticket) {
  if (COLLAPSED.has(ticket.status)) {
    return [
      `<li class="ticket-board__card ticket-board__card--collapsed" data-ticket="${escapeHtml(ticket.id)}">`,
      `<span class="mono ticket-board__id">${escapeHtml(ticket.id)}</span>`,
      `<span class="ticket-board__mark" aria-hidden="true">${ticket.status === "done" ? "\u2713" : "\u2715"}</span>`,
      weightChip(ticket),
      `<span class="ticket-board__title" title="${escapeHtml(ticket.title)}">${escapeHtml(ticket.title)}</span>`,
      "</li>",
    ].join("");
  }
  return [
    `<li class="ticket-board__card" data-ticket="${escapeHtml(ticket.id)}">`,
    `<span class="mono ticket-board__id">${escapeHtml(ticket.id)}</span>`,
    `<span class="ticket-board__title">${escapeHtml(ticket.title)}</span>`,
    '<span class="ticket-board__meta">',
    weightChip(ticket),
    scopeChips(ticket.scope),
    acceptanceCount(ticket.acceptance),
    "</span>",
    "</li>",
  ].join("");
}

function column({ status, label }, tickets) {
  // Weight desc; sort is stable, so equal weights keep the incoming order.
  const ordered = [...tickets].sort((a, b) => (Number(b.weight ?? 0) || 0) - (Number(a.weight ?? 0) || 0));
  const cards = ordered.map(card).join("");
  return [
    `<section class="ticket-board__column" data-column="${status}" aria-labelledby="ticket-column-${status}">`,
    `<h3 class="ticket-board__heading" id="ticket-column-${status}">`,
    `<span>${label}</span>`,
    `<span class="mono">${tickets.length}</span>`,
    "</h3>",
    `<ul class="ticket-board__list">${cards}</ul>`,
    "</section>",
  ].join("");
}

function filterSelect(element) {
  if (typeof element?.closest !== "function") return null;
  const panel = element.closest(".panel");
  return panel?.querySelector("[data-ticket-filter]") ?? null;
}

const latest = { element: null, state: null };

function bindFilter(select) {
  if (select.dataset.bound === "true") return;
  select.dataset.bound = "true";
  // The select sits inside <summary>: keep its clicks from toggling the panel.
  select.addEventListener("click", (event) => event.preventDefault());
  select.addEventListener("keydown", (event) => event.stopPropagation());
  select.addEventListener("change", () => {
    if (latest.element && latest.state) mount(latest.element, latest.state);
  });
}

function paintTopProgress(element, tickets) {
  const root = element?.ownerDocument ?? (typeof document === "undefined" ? null : document);
  if (!root) return;
  const { done, total, percent } = ticketCompletion(tickets);
  const bar = root.querySelector?.("#run-progress");
  const fill = root.querySelector?.("#run-progress-fill");
  const label = root.querySelector?.("#run-progress-label");
  if (bar) bar.setAttribute("aria-valuenow", String(percent));
  if (fill) fill.style.width = `${percent}%`;
  if (label) label.textContent = `${done}/${total} tickets`;
}

export function mount(element, state) {
  const tickets = Array.isArray(state?.tickets) ? state.tickets : [];
  const select = filterSelect(element);
  if (select) bindFilter(select);
  latest.element = element;
  latest.state = state;

  if (tickets.length === 0) {
    paintTopProgress(element, tickets);
    element.innerHTML = '<p class="empty">No tickets yet.</p>';
    return;
  }

  const visible = filterTickets(tickets, select?.value ?? "all");
  const { done, total, percent } = ticketCompletion(visible);
  paintTopProgress(element, visible);

  const columns = COLUMNS.map((entry) =>
    column(entry, visible.filter((ticket) => ticket.status === entry.status)),
  );

  element.innerHTML = [
    "<style>",
    STYLES,
    "</style>",
    '<div class="ticket-board">',
    '<div class="ticket-board__progress">',
    `<div class="progress" role="progressbar" aria-label="Ticket completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">`,
    `<div class="progress__fill" style="width: ${percent}%"></div>`,
    "</div>",
    `<p class="ticket-board__progress-label muted"><span class="mono">${percent}%</span> done · ${done}/${total}</p>`,
    "</div>",
    '<div class="ticket-board__columns">',
    ...columns,
    "</div>",
    "</div>",
  ].join("");
}
