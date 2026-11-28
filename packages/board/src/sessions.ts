import { createOpencodeClient, type Event, type OpencodeClient, type Session } from "@opencode-ai/sdk";

const DEFAULT_BASE_URL = "http://127.0.0.1:4096";

export interface BoardSessionsOptions {
  /** Running OpenCode server; defaults to `OPENCODE_URL` then 127.0.0.1:4096. */
  baseUrl?: string;
  /** Workspace the sessions belong to; defaults to the server's own directory. */
  directory?: string;
}

/** Dashboard-facing session feed; prompts return immediately and progress arrives as events. */
export class BoardSessions {
  private readonly client: OpencodeClient;

  constructor(options: BoardSessionsOptions = {}) {
    this.client = createOpencodeClient({
      baseUrl: options.baseUrl ?? process.env.OPENCODE_URL ?? DEFAULT_BASE_URL,
      directory: options.directory,
      throwOnError: true,
    });
  }

  async list(): Promise<Session[]> {
    const result = await this.client.session.list({ throwOnError: true });
    return result.data;
  }

  async create(title?: string): Promise<Session> {
    const result = await this.client.session.create({ body: { title }, throwOnError: true });
    return result.data;
  }

  async prompt(sessionID: string, text: string): Promise<void> {
    await this.client.session.promptAsync({
      path: { id: sessionID },
      body: { parts: [{ type: "text", text }] },
      throwOnError: true,
    });
  }

  async *events(signal?: AbortSignal): AsyncIterable<Event> {
    const { stream } = await this.client.event.subscribe({ signal });
    yield* stream;
  }
}
