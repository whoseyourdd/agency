const MAX_COMMITS = 25;
const VIEW_WIDTH = 480;
const ROW_HEIGHT = 22;
const PADDING = 10;
const RAIL_X = 16;
const HASH_X = 30;
const REF_X = 74;
const SUBJECT_X = 190;

const STYLES = `
.git-graph { width: 100%; height: auto; }
.git-graph text { font-family: var(--font-mono); font-size: 11px; }
.git-graph__rail, .git-graph__rung { stroke: var(--line); stroke-width: 1; }
.git-graph__node { fill: var(--accent); }
.git-graph__node--feat { fill: var(--accent); }
.git-graph__node--fix { fill: var(--bad); }
.git-graph__node--chore { fill: var(--muted); }
.git-graph__node--docs { fill: var(--info); }
.git-graph__node--refactor { fill: var(--status-review); }
.git-graph__node--old { fill: var(--muted); opacity: 0.55; }
.git-graph__node--merge { fill: var(--surface); stroke: var(--accent); stroke-width: 2; }
.git-graph__hash { fill: var(--muted); }
.git-graph__ref { fill: var(--accent); font-weight: 600; }
.git-graph__subject { fill: var(--ink); font-family: var(--font-sans); font-size: 12px; }
.git-graph__footer { margin: 2px 0 0; color: var(--muted); font-size: var(--text-xs); }
`;

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

const PREFIX_CLASSES = new Set(["feat", "fix", "chore", "docs", "refactor"]);

function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

function truncate(value, max) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function refsFor(commit) {
  if (!Array.isArray(commit.refs)) return "";
  return truncate(
    commit.refs
      .map((ref) => String(ref).replace(/^HEAD -> /, ""))
      .filter(Boolean)
      .join(" "),
    17,
  );
}

// Squash messages end with the ticket id: "feat: title (feat-ticket-id)".
function ticketIdFor(subject) {
  const match = /\(([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\)\s*$/i.exec(subject);
  return match ? match[1].replace(/^\//, "") : "";
}

function prefixFor(subject, ticketId) {
  if (ticketId) return ticketId.slice(0, ticketId.indexOf("-"));
  const match = /^([a-z]+):/i.exec(subject);
  return match ? match[1].toLowerCase() : "";
}

function isCurrentRun(commit, ticketIds) {
  const ticketId = ticketIdFor(String(commit.subject ?? ""));
  return ticketId !== "" && ticketIds.has(ticketId);
}

function isMerge(commit) {
  return Array.isArray(commit.parents) && commit.parents.length > 1;
}

function nodeFor(commit, y, prefix) {
  if (isMerge(commit)) {
    return `<rect class="git-graph__node git-graph__node--merge" x="${RAIL_X - 3}" y="${y - 3}" width="6" height="6" transform="rotate(45 ${RAIL_X} ${y})"/>`;
  }
  if (prefix === null) {
    return `<circle class="git-graph__node git-graph__node--old" cx="${RAIL_X}" cy="${y}" r="2.5"/>`;
  }
  const modifier = PREFIX_CLASSES.has(prefix) ? ` git-graph__node--${prefix}` : "";
  return `<circle class="git-graph__node${modifier}" cx="${RAIL_X}" cy="${y}" r="4"/>`;
}

function rowFor(commit, y, ticketIds) {
  const subject = String(commit.subject ?? "");
  const ticketId = ticketIdFor(subject);
  const currentRun = ticketId !== "" && ticketIds.has(ticketId);
  const prefix = currentRun ? prefixFor(subject, ticketId) : null;
  const rung = `<line class="git-graph__rung" x1="${RAIL_X}" y1="${y}" x2="${RAIL_X + 8}" y2="${y}"/>`;
  const node = nodeFor(commit, y, prefix);
  // Older commits are context only: a small dot on the rail, no label.
  if (!currentRun || isMerge(commit)) return [rung, node].join("");

  const refs = refsFor(commit);
  return [
    rung,
    node,
    `<text class="git-graph__hash" x="${HASH_X}" y="${y + 4}">${escapeXml(commit.shortHash)}</text>`,
    refs ? `<text class="git-graph__ref" x="${REF_X}" y="${y + 4}">${escapeXml(refs)}</text>` : "",
    `<text class="git-graph__subject" x="${SUBJECT_X}" y="${y + 4}">${escapeXml(truncate(String(commit.subject ?? ""), 44))}</text>`,
  ].join("");
}

export function mount(element, state) {
  const history = Array.isArray(state?.gitGraph) ? state.gitGraph : [];
  if (history.length === 0) {
    element.innerHTML = '<p class="empty">No commits yet.</p>';
    return;
  }

  const commits = history.slice(0, MAX_COMMITS);
  const tickets = Array.isArray(state?.tickets) ? state.tickets : [];
  const ticketIds = new Set(tickets.map((ticket) => String(ticket?.id ?? "").replace(/^\//, "")));
  const bottom = PADDING + (commits.length - 1) * ROW_HEIGHT + ROW_HEIGHT / 2;
  const rows = commits.map((commit, index) => rowFor(commit, PADDING + index * ROW_HEIGHT + ROW_HEIGHT / 2, ticketIds));
  const runCount = commits.filter((commit) => isCurrentRun(commit, ticketIds)).length;
  const total = Number(state?.gitGraphTotal ?? commits.length);
  const footer =
    total > commits.length
      ? `<p class="git-graph__footer">Showing latest ${commits.length} of ${total} commits.</p>`
      : "";

  element.innerHTML = [
    `<svg class="git-graph" viewBox="0 0 ${VIEW_WIDTH} ${bottom + PADDING}" role="img" aria-label="Git graph, ${runCount} current run commits of ${commits.length} shown">`,
    `<title>Git graph, ${runCount} current run commits of ${commits.length} shown</title>`,
    `<style>${STYLES}</style>`,
    `<line class="git-graph__rail" x1="${RAIL_X}" y1="${PADDING - 4}" x2="${RAIL_X}" y2="${bottom + 4}"/>`,
    ...rows,
    "</svg>",
    footer,
  ].join("");
}
