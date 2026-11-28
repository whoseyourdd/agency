const MAX_EVENTS = 30;
const LIVE_WINDOW_MS = 60_000;
const PIN_THRESHOLD_PX = 8;

const STYLES = `
.session-panel { display: flex; flex-direction: column; gap: var(--space-2); }
.session-panel__header { display: flex; align-items: center; gap: var(--space-2); }
.session-panel__heading { flex: none; margin: 0; color: var(--muted); font-size: var(--text-xs); font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.session-panel__create, .session-panel__prompt { display: flex; gap: var(--space-2); }
.session-panel__header .session-panel__create { flex: 1; min-width: 0; max-width: 360px; }
.session-panel__create .input, .session-panel__prompt .input { flex: 1; min-width: 0; }
.session-panel__prompt .input { min-height: 2em; max-height: 7em; resize: vertical; }
.session-panel .button:disabled, .session-panel .input:disabled { opacity: 0.55; cursor: not-allowed; }
.session-panel .input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--accent); }
.session-panel__notice { margin: 0; font-size: var(--text-sm); }
.session-panel__notice[data-kind="ok"] { color: var(--good); }
.session-panel__notice[data-kind="error"] { color: var(--bad); }
.session-panel__body { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(0, 1.4fr); gap: var(--space-3); align-items: start; }
.session-panel__list { display: flex; flex-direction: column; gap: var(--space-1); max-height: 260px; margin: 0; padding: 0; overflow: auto; list-style: none; }
.session-panel__session { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0 var(--space-2); align-items: baseline; width: 100%; padding: var(--space-1) var(--space-2); border: 1px solid var(--line); border-left: 3px solid transparent; border-radius: var(--radius-sm); background: var(--bg); color: var(--ink); font: inherit; font-size: var(--text-sm); line-height: var(--leading-snug); text-align: left; cursor: pointer; }
.session-panel__session:hover { border-color: var(--muted); }
.session-panel__session[aria-pressed="true"] { border-left-color: var(--accent); }
.session-panel__badge[data-status="live"] { color: var(--status-done); }
.session-panel__badge[data-status="idle"] { color: var(--muted); }
.session-panel__session-title { grid-column: 2; grid-row: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-panel__session-age { grid-column: 3; grid-row: 1; color: var(--muted); font-family: var(--font-mono); font-size: var(--text-xs); white-space: nowrap; }
.session-panel__session-id { grid-column: 2 / -1; grid-row: 2; overflow: hidden; color: var(--muted); font-family: var(--font-mono); font-size: var(--text-xs); text-overflow: ellipsis; white-space: nowrap; }
.session-panel__detail { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.session-panel__selected { margin: 0; font-size: var(--text-sm); }
.session-panel__feed-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.session-panel__feed-title { margin: 0; color: var(--muted); font-size: var(--text-xs); font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.session-panel__pause { flex: none; padding: 0 var(--space-2); font-family: var(--font-mono); font-size: var(--text-xs); line-height: 1.6; }
.session-panel__pause[data-paused="true"] { border-color: var(--accent); color: var(--accent); }
.session-panel__feed { display: flex; flex-direction: column; gap: var(--space-1); max-height: 200px; margin: 0; padding: 0; overflow: auto; list-style: none; }
.session-panel__event { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-2); padding: var(--space-1) 0; border-bottom: 1px solid var(--line); font-size: var(--text-sm); }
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
  '<div class="session-panel__header">',
  '<h3 class="session-panel__heading">Sessions</h3>',
  '<form class="session-panel__create" data-role="create">',
  '<input class="input" data-role="title" aria-label="New session title" placeholder="New session" autocomplete="off">',
  '<button class="button button--primary" type="submit">Create</button>',
  "</form>",
  "</div>",
  '<p class="session-panel__notice" data-role="notice" role="status" hidden></p>',
  '<div class="session-panel__body">',
  '<ul class="session-panel__list" data-role="sessions" aria-label="Sessions"></ul>',
  '<div class="session-panel__detail">',
  '<p class="session-panel__selected muted" data-role="selected">Loading sessions…</p>',
  '<form class="session-panel__prompt" data-role="prompt">',
  '<textarea class="input" data-role="text" aria-label="Prompt text" placeholder="Prompt the selected session" rows="1" autocomplete="off" disabled></textarea>',
  '<button class="button" data-role="send" type="submit" disabled>Send</button>',
  "</form>",
  '<p class="session-panel__notice" data-role="prompt-notice" role="alert" hidden></p>',
  '<div class="session-panel__feed-head">',
  '<h3 class="session-panel__feed-title">Events</h3>',
  '<button class="button session-panel__pause" data-role="pause" type="button" aria-label="Pause event feed">Pause</button>',
  "</div>",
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

/** Compact age for a session row, based on its last update. */
export function relativeAge(timestamp, now = Date.now()) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return "";
  const seconds = Math.max(0, Math.round((now - value) / 1000));
  if (seconds < 10) return "now";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** A session is live while its update time is inside the live window. */
export function sessionStatus(session, now = Date.now()) {
  const updated = Number(session?.time?.updated ?? session?.time?.created);
  return Number.isFinite(updated) && now - updated < LIVE_WINDOW_MS ? "live" : "idle";
}

export function renderSessions(sessions, selectedID, now = Date.now()) {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return '<li class="empty">No sessions yet.</li>';
  }
  return sessions
    .map((session) => {
      const id = String(session?.id ?? "");
      const title = String(session?.title || id);
      const selected = id === selectedID;
      const status = sessionStatus(session, now);
      const updated = Number(session?.time?.updated ?? session?.time?.created);
      const age = relativeAge(updated, now);
      return [
        "<li>",
        `<button type="button" class="session-panel__session" data-session-id="${escapeHtml(id)}" aria-pressed="${selected}">`,
        `<span class="session-panel__badge" data-status="${status}">${status}</span>`,
        `<span class="session-panel__session-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>`,
        age ? `<span class="session-panel__session-age">${escapeHtml(age)}</span>` : "",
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
  const promptNotice = element.querySelector('[data-role="prompt-notice"]');
  const pauseButton = element.querySelector('[data-role="pause"]');
  const feed = element.querySelector('[data-role="feed"]');

  let sessions = [];
  let selectedID = "";
  let sending = false;
  let paused = false;
  let pendingEvents = 0;
  const events = [];

  function setNotice(message, kind) {
    if (!notice) return;
    notice.hidden = !message;
    notice.textContent = message ?? "";
    notice.dataset.kind = kind ?? "";
  }

  function setPromptNotice(message) {
    if (!promptNotice) return;
    promptNotice.hidden = !message;
    promptNotice.textContent = message ?? "";
  }

  function setPromptEnabled(enabled) {
    const usable = enabled && !sending;
    if (promptInput) promptInput.disabled = !usable;
    if (sendButton) sendButton.disabled = !usable;
  }

  function paintPause() {
    if (!pauseButton) return;
    pauseButton.textContent = paused ? (pendingEvents ? `Resume · ${pendingEvents} new` : "Resume") : "Pause";
    pauseButton.dataset.paused = String(paused);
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
    if (!feed) return;
    feed.innerHTML = events.map((entry) => renderEvent(entry.event, entry.time)).join("");
    if (paused) {
      pendingEvents += 1;
      paintPause();
    } else {
      feed.scrollTop = feed.scrollHeight;
    }
  }

  function togglePause() {
    paused = !paused;
    if (!paused) {
      pendingEvents = 0;
      if (feed) feed.scrollTop = feed.scrollHeight;
    }
    paintPause();
  }

  function atBottom() {
    if (!feed) return true;
    return feed.scrollHeight - feed.scrollTop - feed.clientHeight <= PIN_THRESHOLD_PX;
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
    if (!promptInput || !selectedID || sending) return;
    const text = promptInput.value.trim();
    if (!text) return;
    sending = true;
    setPromptEnabled(true);
    setPromptNotice("");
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
      setPromptNotice(`Prompt failed: ${error instanceof Error ? error.message : "unknown error"}`);
    } finally {
      sending = false;
      setPromptEnabled(Boolean(selectedID));
    }
  }

  createForm?.addEventListener("submit", createSession);
  promptForm?.addEventListener("submit", sendPrompt);
  pauseButton?.addEventListener("click", togglePause);
  promptInput?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    promptForm?.requestSubmit?.();
  });
  feed?.addEventListener("scroll", () => {
    if (atBottom() && paused) {
      paused = false;
      pendingEvents = 0;
      paintPause();
    } else if (!atBottom() && !paused) {
      paused = true;
      paintPause();
    }
  });
  list?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-session-id]");
    if (button) selectSession(button.dataset.sessionId);
  });

  mounted.set(element, () => loadSessions());
  paintPause();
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
