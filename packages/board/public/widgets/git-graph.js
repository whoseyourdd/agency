const MAX_COMMITS = 40;
const VIEW_WIDTH = 480;
const ROW_HEIGHT = 26;
const PADDING = 10;
const RAIL_X = 16;
const HASH_X = 34;
const REF_X = 98;
const SUBJECT_X = 210;
const SUBJECT_WITHOUT_REF = 110;

const STYLES = `
.git-graph { width: 100%; height: auto; }
.git-graph text { font-family: var(--font-mono); font-size: 11px; }
.git-graph__rail, .git-graph__rung { stroke: var(--line); stroke-width: 1; }
.git-graph__node { fill: var(--accent); }
.git-graph__node--merge { fill: var(--surface); stroke: var(--accent); stroke-width: 2; }
.git-graph__hash { fill: var(--muted); }
.git-graph__ref { fill: var(--accent); font-weight: 600; }
.git-graph__subject { fill: var(--ink); font-family: var(--font-sans); font-size: 12px; }
`;

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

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

export function mount(element, state) {
  const history = Array.isArray(state?.gitGraph) ? state.gitGraph : [];
  if (history.length === 0) {
    element.innerHTML = '<p class="empty">No commits yet.</p>';
    return;
  }

  const commits = history.slice(0, MAX_COMMITS);
  const bottom = PADDING + (commits.length - 1) * ROW_HEIGHT + ROW_HEIGHT / 2;
  const rows = commits.map((commit, index) => {
    const y = PADDING + index * ROW_HEIGHT + ROW_HEIGHT / 2;
    const refs = refsFor(commit);
    const subjectX = refs ? SUBJECT_X : SUBJECT_WITHOUT_REF;
    return [
      `<line class="git-graph__rung" x1="${RAIL_X}" y1="${y}" x2="${RAIL_X + 10}" y2="${y}"/>`,
      `<circle class="git-graph__node${Array.isArray(commit.parents) && commit.parents.length > 1 ? " git-graph__node--merge" : ""}" cx="${RAIL_X}" cy="${y}" r="3.5"/>`,
      `<text class="git-graph__hash" x="${HASH_X}" y="${y + 4}">${escapeXml(commit.shortHash)}</text>`,
      refs ? `<text class="git-graph__ref" x="${REF_X}" y="${y + 4}">${escapeXml(refs)}</text>` : "",
      `<text class="git-graph__subject" x="${subjectX}" y="${y + 4}">${escapeXml(truncate(String(commit.subject ?? ""), 42))}</text>`,
    ].join("");
  });

  element.innerHTML = [
    `<svg class="git-graph" viewBox="0 0 ${VIEW_WIDTH} ${bottom + PADDING}" role="img" aria-label="Git graph, ${commits.length} recent commits">`,
    `<title>Git graph, ${commits.length} recent commits</title>`,
    `<style>${STYLES}</style>`,
    `<line class="git-graph__rail" x1="${RAIL_X}" y1="${PADDING - 4}" x2="${RAIL_X}" y2="${bottom + 4}"/>`,
    ...rows,
    "</svg>",
  ].join("");
}
