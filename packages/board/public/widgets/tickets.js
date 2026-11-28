const COLUMNS = [
  { status: "pending", label: "Pending" },
  { status: "ready", label: "Ready" },
  { status: "in_progress", label: "In progress" },
  { status: "review", label: "Review" },
  { status: "blocked", label: "Blocked" },
  { status: "done", label: "Done" },
  { status: "cancelled", label: "Cancelled" },
];

const STYLES = `
.ticket-board { display: flex; flex-direction: column; gap: 14px; }
.ticket-board__progress { display: flex; align-items: center; gap: 10px; }
.ticket-board__progress .progress { flex: 1; }
.ticket-board__progress-label { margin: 0; white-space: nowrap; }
.ticket-board__columns { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(150px, 1fr); gap: 10px; align-items: start; overflow-x: auto; padding-bottom: 2px; }
.ticket-board__column { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.ticket-board__heading { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; margin: 0; padding-bottom: 6px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.ticket-board__list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.ticket-board__card { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border: 1px solid var(--line); border-left: 3px solid var(--muted); border-radius: 6px; background: var(--bg); }
.ticket-board__id { color: var(--muted); overflow-wrap: anywhere; }
.ticket-board__title { overflow-wrap: anywhere; }
.ticket-board__column[data-column="pending"] .ticket-board__card { border-left-color: var(--status-pending); }
.ticket-board__column[data-column="ready"] .ticket-board__card { border-left-color: var(--status-ready); }
.ticket-board__column[data-column="in_progress"] .ticket-board__card { border-left-color: var(--status-in-progress); }
.ticket-board__column[data-column="review"] .ticket-board__card { border-left-color: var(--status-review); }
.ticket-board__column[data-column="blocked"] .ticket-board__card { border-left-color: var(--status-blocked); }
.ticket-board__column[data-column="done"] .ticket-board__card { border-left-color: var(--status-done); }
.ticket-board__column[data-column="cancelled"] .ticket-board__card { border-left-color: var(--status-cancelled); }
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

function card(ticket) {
  return [
    `<li class="ticket-board__card" data-ticket="${escapeHtml(ticket.id)}">`,
    `<span class="mono ticket-board__id">${escapeHtml(ticket.id)}</span>`,
    `<span class="ticket-board__title">${escapeHtml(ticket.title)}</span>`,
    "</li>",
  ].join("");
}

function column({ status, label }, tickets) {
  const cards = tickets.map(card).join("");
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

export function mount(element, state) {
  const tickets = Array.isArray(state?.tickets) ? state.tickets : [];
  if (tickets.length === 0) {
    element.innerHTML = '<p class="empty">No tickets yet.</p>';
    return;
  }

  // Cancelled tickets leave the plan, so they do not hold completion below 100%.
  const activeTickets = tickets.filter((ticket) => ticket.status !== "cancelled");
  const doneTickets = activeTickets.filter((ticket) => ticket.status === "done");
  const percent = activeTickets.length === 0 ? 0 : Math.round((doneTickets.length / activeTickets.length) * 100);

  const columns = COLUMNS.map((entry) =>
    column(entry, tickets.filter((ticket) => ticket.status === entry.status)),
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
    `<p class="ticket-board__progress-label muted"><span class="mono">${percent}%</span> done · ${doneTickets.length}/${activeTickets.length}</p>`,
    "</div>",
    '<div class="ticket-board__columns">',
    ...columns,
    "</div>",
    "</div>",
  ].join("");
}
