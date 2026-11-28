/**
 * The exact OpenCode V2 plugin surface pinned in docs/P0-sdk-notes.md.
 * Kept structural so the same wiring is testable without a host process.
 */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

export interface ToolDefinition {
  name: string;
  description: string;
  input: unknown;
  options?: { namespace?: string; codemode?: boolean };
  execute: (input: any, context: unknown) => Promise<{ content: string }>;
}

export interface ToolEditor {
  namespace(namespace: { name: string; description: string }): void;
  add(tool: ToolDefinition): void;
}

export interface CommandEditor {
  add(command: {
    name: string;
    description?: string;
    execute: (input: {
      sessionID: string;
      prompt: { text: string };
      delivery?: unknown;
    }) => Promise<void>;
  }): void;
}

export interface SessionHost {
  create(input: { title: string; parentID?: string }): Promise<{ id: string }>;
  switchModel(input: {
    sessionID: string;
    model: { id: string; providerID: string };
  }): Promise<void>;
  update(input: { sessionID: string; permissions: PermissionRule[] }): Promise<void>;
  prompt(input: { sessionID: string; text: string }): Promise<unknown>;
  synthetic?(input: { sessionID: string; text: string }): Promise<unknown>;
  wait?(input: { sessionID: string }): Promise<void>;
}

export interface AgencyEvent {
  type: string;
  data?: { sessionID?: string };
}

export interface EventHost {
  subscribe(options: {
    types: string[];
    signal?: AbortSignal;
  }): AsyncIterable<AgencyEvent>;
}

export interface AgencyContext {
  options: Record<string, unknown>;
  /** The workspace the plugin instance loaded in — the repo root for all git + state. */
  location?: { directory?: string };
  tool: { transform(callback: (editor: ToolEditor) => void): Promise<unknown> };
  command: { transform(callback: (editor: CommandEditor) => void): Promise<unknown> };
  skill: {
    list?(input?: Record<string, unknown>): Promise<readonly { id?: string }[]>;
    transform(callback: (editor: SkillEditor) => void): Promise<unknown>;
  };
  session: SessionHost;
  event: EventHost;
}

export interface SkillEditor {
  get?(id: string): { id: string } | undefined;
  add(skill: {
    id: string;
    name: string;
    description: string;
    path: string;
    content: string;
  }): void;
  update(id: string, update: (skill: Record<string, unknown>) => void): void;
  remove(id: string): void;
}
