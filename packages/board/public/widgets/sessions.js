const MAX_EVENTS = 30;

const STYLES = `
.session-panel { display: flex; flex-direction: column; gap: 12px; }
.session-panel__create, .session-panel__prompt { display: flex; gap: 8px; }
.session-panel__create .input, .session-panel__prompt .input { flex: 1; min-width: 0; }
.session-panel .button:disabled { opacity: 0.55; cursor: not-allowed; }
.session-panel__notice { margin: 0; font-size: 0.8125rem; }
.session-panel__notice[data-kind="ok"] { color: var(--good); }
.session-panel__notice[data-kind="error"] { color: var(--bad); }
.session-panel__body { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(0, 1.4fr); gap: 14px; align-items: start; }
.session-panel__list { display: flex; flex-direction: column; gap: 6px; max-height: 260px; margin: 0; padding: 0; overflow: auto; list-style: none; }
.session-panel__session { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; padding: 7px 10px; border: 1px solid var(--line); border-left: 3px solid transparent; border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.session-panel__session:hover { border-color: var(--muted); }
.session-panel__session[aria-pressed="true"] { border-left-color: var(--accent); }
.session-panel__session-title { overflow-wrap: anywhere; }
.session-panel__session-id { color: var(--muted); }
.session-panel__detail { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.session-panel__selected { margin: 0; font-size: 0.8125rem; }
.session-panel__feed-title { margin: 0; color: var(--muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.session-panel__feed { display: flex; flex-direction: column; gap: 4px; max-height: 200px; margin: 0; padding: 0; overflow: auto; list-style: none; }
.session-panel__event { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 0; border-bottom: 1px solid var(--line); font-size: 0.75rem; }
.session-panel__event-time { color: var(--muted); font-family: var(--font-mono); }
.session-panel__event-type { color: var(--info); font-family: var(--font-mono); }
.session-panel__event-detail { color: var(--muted); overflow-wrap: anywhere; }
@media (max-width: 600px) { .session-panel__body { grid-template-columns: 1fr; } }
`;

const TEMPLATE = [
  "<style>",
  STYLES,
  "</style>",
  '<div class="session-panel">',
  '<form class="session-panel__create" data-role="create">',
  '<input class="input" data-role="title" aria-label="New session title" placeholder="New session title" autocomplete="off">',
  '<button class="button button--primary" type="submit">Create</button>',
  "</form>",
  '<p class="session-panel__notice" data-role="notice" role="status" hidden></p>',
  '<div class="session-panel__body">',
  '<ul class="session-panel__list" data-role="sessions" aria-label="Sessions"></ul>',
  '<div class="session-panel__detail">',
  '<p class="session-panel__selected muted" data-role="selected">Loading sessions…</p>',
  '<form class="session-panel__prompt" data-role="prompt">',
  '<input class="input" data-role="text" aria-label="Prompt text" placeholder="Prompt the selected session" autocomplete="off" disabled>',
  '<button class="button" data-role="send" type="submit" disabled>Send</button>',
  "</form>",
  '<h3 class="session-panel__feed-title">Events</h3>',
  '<ol class="session-panel__feed" data-role="feed" aria-live="polite" aria-relevant="additions"></ol>',
  "</div>",
  "</div>",
  "</div>",
].join("");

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

function truncate(value, max) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function renderSessions(sessions, selectedID) {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return '<li class="empty">No sessions yet.</li>';
  }
  return sessions
    .map((session) => {
      const id = String(session?.id ?? "");
      const title = String(session?.title || id);
      const selected = id === selectedID;
      return [
        "<li>",
        `<button type="button" class="session-panel__session" data-session-id="${escapeHtml(id)}" aria-pressed="${selected}">`,
        `<span class="session-panel__session-title">${escapeHtml(title)}</span>`,
        `<span class="mono session-panel__session-id">${escapeHtml(id)}</span>`,
        "</button>",
        "</li>",
      ].join("");
    })
    .join("");
}

export function describeEvent(event) {
  const properties = typeof event?.properties === "object" && event.properties !== null ? event.properties : {};
  const part = properties.part;
  const info = properties.info;
  const error = properties.error;
  const sessionID = properties.sessionID ?? info?.sessionID ?? part?.sessionID;

  let detail = "";
  if (typeof part?.text === "string" && part.text.trim()) detail = part.text;
  else if (typeof info?.role === "string") detail = `${info.role} message`;
  else if (typeof part?.type === "string") detail = part.type;
  else if (typeof properties.title === "string") detail = properties.title;
  else if (typeof error?.message === "string") detail = error.message;

  return {
    label: typeof event?.type === "string" ? event.type : "event",
    sessionID: sessionID === undefined ? "" : String(sessionID),
    detail: truncate(String(detail).replace(/\s+/g, " ").trim(), 90),
  };
}

export function renderEvent(event, time) {
  const { label, sessionID, detail } = describeEvent(event);
  return [
    '<li class="session-panel__event" data-event>',
    `<time class="session-panel__event-time">${escapeHtml(time)}</time>`,
    `<span class="session-panel__event-type">${escapeHtml(label)}</span>`,
    sessionID ? `<span class="mono">${escapeHtml(sessionID)}</span>` : "",
    detail ? `<span class="session-panel__event-detail">${escapeHtml(detail)}</span>` : "",
    "</li>",
  ].join("");
}

const mounted = new WeakMap();

function setPanelCount(element, count) {
  const slot = element.closest?.(".panel")?.querySelector?.('[data-count="sessions"]');
  if (slot) slot.textContent = String(count);
}

export function mount(element) {
  if (!element) return;
  const refresh = mounted.get(element);
  if (refresh) {
    void refresh();
    return;
  }
  element.innerHTML = TEMPLATE;

  const createForm = element.querySelector('[data-role="create"]');
  const titleInput = element.querySelector('[data-role="title"]');
  const notice = element.querySelector('[data-role="notice"]');
  const list = element.querySelector('[data-role="sessions"]');
  const selectedLabel = element.querySelector('[data-role="selected"]');
  const promptForm = element.querySelector('[data-role="prompt"]');
  const promptInput = element.querySelector('[data-role="text"]');
  const sendButton = element.querySelector('[data-role="send"]');
  const feed = element.querySelector('[data-role="feed"]');

  let sessions = [];
  let selectedID = "";
  const events = [];

  function setNotice(message, kind) {
    if (!notice) return;
    notice.hidden = !message;
    notice.textContent = message ?? "";
    notice.dataset.kind = kind ?? "";
  }

  function setPromptEnabled(enabled) {
    if (promptInput) promptInput.disabled = !enabled;
    if (sendButton) sendButton.disabled = !enabled;
  }

  function paint() {
    if (list) list.innerHTML = renderSessions(sessions, selectedID);
    const selected = sessions.find((session) => session.id === selectedID);
    if (selectedLabel) {
      selectedLabel.textContent = selected
        ? `Prompting ${selected.title || selected.id} · ${selected.id}`
        : "Select a session to prompt.";
    }
    setPromptEnabled(Boolean(selected));
  }

  function selectSession(sessionID) {
    selectedID = sessionID;
    paint();
  }

  function appendEvent(event) {
    events.push({ event, time: new Date().toLocaleTimeString() });
    if (events.length > MAX_EVENTS) events.shift();
    if (feed) feed.innerHTML = events.map((entry) => renderEvent(entry.event, entry.time)).join("");
  }

  async function loadSessions(preferredID) {
    try {
      const response = await fetch("/api/sessions");
      if (!response.ok) throw new Error(`sessions request failed (${response.status})`);
      const loaded = await response.json();
      sessions = Array.isArray(loaded) ? loaded : [];
      if (preferredID && sessions.some((session) => session.id === preferredID)) selectedID = preferredID;
      if (!sessions.some((session) => session.id === selectedID)) selectedID = sessions[0]?.id ?? "";
      paint();
      setPanelCount(element, sessions.length);
      setNotice("");
    } catch (error) {
      setNotice(`Sessions unavailable: ${error instanceof Error ? error.message : "unknown error"}`, "error");
    }
  }

  async function createSession(event) {
    event.preventDefault();
    if (!titleInput) return;
    const title = titleInput.value.trim();
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new Error(`create request failed (${response.status})`);
      const created = await response.json();
      titleInput.value = "";
      await loadSessions(created?.id);
      setNotice("Session created.", "ok");
    } catch (error) {
      setNotice(`Create failed: ${error instanceof Error ? error.message : "unknown error"}`, "error");
    }
  }

  async function sendPrompt(event) {
    event.preventDefault();
    if (!promptInput || !selectedID) return;
    const text = promptInput.value.trim();
    if (!text) return;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(selectedID)}/prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error(`prompt request failed (${response.status})`);
      promptInput.value = "";
      setNotice("Prompt sent.", "ok");
    } catch (error) {
      setNotice(`Prompt failed: ${error instanceof Error ? error.message : "unknown error"}`, "error");
    }
  }

  createForm?.addEventListener("submit", createSession);
  promptForm?.addEventListener("submit", sendPrompt);
  list?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-session-id]");
    if (button) selectSession(button.dataset.sessionId);
  });

  mounted.set(element, () => loadSessions());
  void loadSessions();

  if (typeof EventSource !== "undefined") {
    const source = new EventSource("/api/sessions/events");
    source.onmessage = (message) => {
      try {
        appendEvent(JSON.parse(message.data));
      } catch {
        // Ignore malformed frames; the stream reconnects on its own.
      }
    };
  }
}
