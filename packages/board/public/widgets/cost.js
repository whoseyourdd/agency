const STYLES = `
.cost-panel { display: flex; flex-direction: column; gap: 14px; }
.cost-panel__line { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.cost-panel__label { color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.cost-panel__amount { color: var(--ink); }
.cost-panel__run .progress { margin-top: 6px; }
.cost-panel__meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; margin-top: 6px; font-size: 0.75rem; }
.cost-panel__run[data-over="true"] .cost-panel__amount { color: var(--bad); }
.cost-panel__run[data-over="true"] .progress__fill { background: var(--bad); }
.cost-panel__heading { margin: 0 0 6px; color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.cost-panel__list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
.cost-panel__ticket { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: baseline; padding: 5px 0; border-bottom: 1px solid var(--line); font-size: 0.75rem; }
.cost-panel__ticket:last-child { border-bottom: 0; }
.cost-panel__ticket[data-over="true"] .cost-panel__ticket-usd { color: var(--bad); }
.cost-panel__ticket-id { overflow-wrap: anywhere; }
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

function amount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export function formatUsd(usd) {
  const value = amount(usd);
  if (value === 0) return "$0.00";
  if (value < 0.01) {
    return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return `$${value.toFixed(2)}`;
}

export function formatTokens(tokens) {
  const value = amount(tokens);
  if (value >= 1_000_000) return `${short(value / 1_000_000)}M tok`;
  if (value >= 1_000) return `${short(value / 1_000)}k tok`;
  return `${Math.round(value)} tok`;
}

function short(value) {
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function ticketRow(ticket, ticketCap) {
  const over = ticketCap > 0 && ticket.usd > ticketCap;
  return [
    `<li class="cost-panel__ticket" data-over="${over}" data-ticket="${escapeHtml(ticket.id)}">`,
    `<span class="mono cost-panel__ticket-id">${escapeHtml(ticket.id)}</span>`,
    `<span class="mono cost-panel__ticket-usd">${formatUsd(ticket.usd)}</span>`,
    `<span class="muted cost-panel__ticket-tokens">${formatTokens(ticket.tokens)}</span>`,
    "</li>",
  ].join("");
}

export function mount(element, state) {
  const costs = state?.costs;
  if (!costs || typeof costs !== "object") {
    element.innerHTML = '<p class="empty">Cost data unavailable.</p>';
    return;
  }
  if (costs.available === false) {
    const reason = typeof costs.error === "string" && costs.error ? `: ${escapeHtml(costs.error)}` : ".";
    element.innerHTML = `<p class="empty">Cost unavailable${reason}</p>`;
    return;
  }

  const runUsd = amount(costs.run?.usd);
  const runTokens = amount(costs.run?.tokens);
  const runCap = amount(costs.guards?.runBudgetUsd);
  const ticketCap = amount(costs.guards?.ticketBudgetUsd);
  const percent = runCap > 0 ? Math.min(100, Math.round((runUsd / runCap) * 100)) : 0;
  const overRun = runCap > 0 && runUsd > runCap;
  const valueText = `${formatUsd(runUsd)} of ${formatUsd(runCap)}${overRun ? ", over budget" : ""}`;

  const tickets = Object.entries(costs.tickets && typeof costs.tickets === "object" ? costs.tickets : {})
    .map(([id, usage]) => ({ id, usd: amount(usage?.usd), tokens: amount(usage?.tokens) }))
    .filter((ticket) => ticket.usd > 0)
    .sort((left, right) => right.usd - left.usd || left.id.localeCompare(right.id));
  const rows = tickets.map((ticket) => ticketRow(ticket, ticketCap)).join("");
  const ticketList =
    tickets.length > 0 ? `<ul class="cost-panel__list">${rows}</ul>` : '<p class="empty">No spend yet.</p>';

  element.innerHTML = [
    "<style>",
    STYLES,
    "</style>",
    '<div class="cost-panel">',
    `<section class="cost-panel__run" data-over="${overRun}">`,
    '<div class="cost-panel__line">',
    '<span class="cost-panel__label">Run spend</span>',
    `<span class="mono cost-panel__amount">${formatUsd(runUsd)} <span class="muted">/ ${formatUsd(runCap)}</span></span>`,
    "</div>",
    `<div class="progress" role="progressbar" aria-label="Run spend" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${escapeHtml(valueText)}">`,
    `<div class="progress__fill" style="width: ${percent}%"></div>`,
    "</div>",
    '<div class="cost-panel__meta">',
    `<span class="muted">${formatTokens(runTokens)}</span>`,
    `<span class="muted">ticket cap ${formatUsd(ticketCap)}</span>`,
    "</div>",
    "</section>",
    '<section class="cost-panel__tickets" aria-label="Per-ticket spend">',
    '<h3 class="cost-panel__heading">Tickets</h3>',
    ticketList,
    "</section>",
    "</div>",
  ].join("");
}
