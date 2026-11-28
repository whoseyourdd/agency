import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { afterEach, test } from "node:test";

const widget = (await import(new URL("../public/widgets/sessions.js", import.meta.url).href)) as {
  mount: (element: { innerHTML: string; querySelector: (selector: string) => FakeNode | null }, state: unknown) => void;
  renderSessions: (sessions: unknown[], selectedID: string) => string;
};

interface ClosestTarget {
  closest?: (selector: string) => { dataset: Record<string, string> } | null;
}

interface FakeEvent {
  preventDefault?: () => void;
  target?: ClosestTarget;
}

type Listener = (event: FakeEvent) => unknown;

interface FakeNode {
  innerHTML: string;
  textContent: string;
  value: string;
  disabled: boolean;
  hidden: boolean;
  dataset: Record<string, string>;
  listeners: Record<string, Listener[]>;
  addEventListener: (type: string, listener: Listener) => void;
}

function fakeNode(): FakeNode {
  const node: FakeNode = {
    innerHTML: "",
    textContent: "",
    value: "",
    disabled: false,
    hidden: false,
    dataset: {},
    listeners: {},
    addEventListener(type, listener) {
      (node.listeners[type] ??= []).push(listener);
    },
  };
  return node;
}

function harness() {
  const nodes = {
    create: fakeNode(),
    title: fakeNode(),
    notice: fakeNode(),
    list: fakeNode(),
    selected: fakeNode(),
    prompt: fakeNode(),
    text: fakeNode(),
    send: fakeNode(),
    feed: fakeNode(),
  };
  const selectors: Record<string, FakeNode> = {
    '[data-role="create"]': nodes.create,
    '[data-role="title"]': nodes.title,
    '[data-role="notice"]': nodes.notice,
    '[data-role="sessions"]': nodes.list,
    '[data-role="selected"]': nodes.selected,
    '[data-role="prompt"]': nodes.prompt,
    '[data-role="text"]': nodes.text,
    '[data-role="send"]': nodes.send,
    '[data-role="feed"]': nodes.feed,
  };
  const root = {
    innerHTML: "",
    querySelector(selector: string): FakeNode | null {
      return selectors[selector] ?? null;
    },
  };
  return { root, nodes };
}

interface FetchCall {
  url: string;
  options?: { method?: string; body?: string };
}

const originalFetch = globalThis.fetch;
const originalEventSource = (globalThis as { EventSource?: unknown }).EventSource;

let fetchCalls: FetchCall[] = [];

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  onmessage: ((message: { data: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
}

function json(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function stubFetch(initial: Array<{ id: string; title: string }>): void {
  let sessions = [...initial];
  fetchCalls = [];
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string | URL, options?: FetchCall["options"]) => {
    const value = String(url);
    fetchCalls.push({ url: value, options });
    if (value === "/api/sessions" && !options) return json(sessions);
    if (value === "/api/sessions" && options?.method === "POST") {
      const created = {
        id: "s-new",
        title: (JSON.parse(String(options.body)) as { title?: string }).title || "Untitled",
      };
      sessions = [...sessions, created];
      return json(created, 201);
    }
    if (/^\/api\/sessions\/[^/]+\/prompt$/.test(value) && options?.method === "POST") {
      return json({}, 202);
    }
    return json({ error: "not found" }, 404);
  }) as unknown as typeof fetch;
}

function stubEventSource(): void {
  FakeEventSource.instances = [];
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
}

afterEach(() => {
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
});

test("mount renders the panel, loads sessions, and connects the event feed once", async () => {
  const { root, nodes } = harness();
  stubFetch([{ id: "s1", title: "<b>one</b>" }]);
  stubEventSource();

  widget.mount(root, {});
  await flush();

  assert.match(root.innerHTML, /data-role="create"/);
  assert.match(nodes.list.innerHTML, /data-session-id="s1"/);
  assert.match(nodes.list.innerHTML, /&lt;b&gt;one&lt;\/b&gt;/);
  assert.doesNotMatch(nodes.list.innerHTML, /<b>one<\/b>/);
  assert.equal(nodes.text.disabled, false);
  assert.equal(FakeEventSource.instances[0]?.url, "/api/sessions/events");

  const requests = fetchCalls.length;
  widget.mount(root, {});
  await flush();
  // Shell polls call mount again: refresh the list, but keep the panel and stream.
  assert.equal(fetchCalls.length, requests + 1);
  assert.equal(FakeEventSource.instances.length, 1);
});

test("creating a session posts the title and selects the new session", async () => {
  const { root, nodes } = harness();
  stubFetch([]);
  stubEventSource();
  widget.mount(root, {});
  await flush();

  nodes.title.value = "New session";
  const submit = nodes.create.listeners.submit?.[0];
  assert.ok(submit);
  await submit({ preventDefault() {} });
  await flush();

  const post = fetchCalls.find((call) => call.options?.method === "POST");
  assert.equal(post?.url, "/api/sessions");
  assert.deepEqual(JSON.parse(String(post?.options?.body)), { title: "New session" });
  assert.match(nodes.list.innerHTML, /data-session-id="s-new"/);
  assert.match(nodes.notice.textContent, /Session created/);
  assert.equal(nodes.title.value, "");
});

test("selecting a session enables prompting and sends to that session", async () => {
  const { root, nodes } = harness();
  stubFetch([
    { id: "s1", title: "One" },
    { id: "s2", title: "Two" },
  ]);
  stubEventSource();
  widget.mount(root, {});
  await flush();

  const button = { dataset: { sessionId: "s2" } };
  nodes.list.listeners.click?.[0]?.({
    target: { closest: (selector) => (selector === "[data-session-id]" ? button : null) },
  });
  assert.match(nodes.selected.textContent, /Two/);

  nodes.text.value = "what changed?";
  const submit = nodes.prompt.listeners.submit?.[0];
  assert.ok(submit);
  await submit({ preventDefault() {} });
  await flush();

  const post = fetchCalls.find((call) => call.url === "/api/sessions/s2/prompt");
  assert.equal(post?.options?.method, "POST");
  assert.deepEqual(JSON.parse(String(post?.options?.body)), { text: "what changed?" });
  assert.equal(nodes.text.value, "");
});

test("event feed renders escaped event details and ignores malformed frames", async () => {
  const { root, nodes } = harness();
  stubFetch([]);
  stubEventSource();
  widget.mount(root, {});
  await flush();

  const source = FakeEventSource.instances[0];
  assert.ok(source?.onmessage);
  source.onmessage({
    data: JSON.stringify({
      type: "message.part.updated",
      properties: { part: { type: "text", text: "<script>alert(1)</script>", sessionID: "s1" } },
    }),
  });

  assert.match(nodes.feed.innerHTML, /message\.part\.updated/);
  assert.match(nodes.feed.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(nodes.feed.innerHTML, /<script>/);
  assert.match(nodes.feed.innerHTML, /s1/);

  const rendered = nodes.feed.innerHTML;
  source.onmessage({ data: "{" });
  assert.equal(nodes.feed.innerHTML, rendered);
});

test("shows an error when the session list cannot be loaded", async () => {
  const { root, nodes } = harness();
  stubFetch([]);
  stubEventSource();
  (globalThis as { fetch: typeof fetch }).fetch = (async () => json({}, 503)) as unknown as typeof fetch;

  widget.mount(root, {});
  await flush();

  assert.equal(nodes.notice.hidden, false);
  assert.match(nodes.notice.textContent, /Sessions unavailable/);
  assert.equal(nodes.notice.dataset.kind, "error");
});
