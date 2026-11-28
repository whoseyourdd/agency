import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { scrub } from "./secrets.js";
import { AgencyError, type BoardPost, type BoardPostKind } from "./types.js";

const THREAD_PATTERN = /^[A-Za-z0-9_#.-]+$/;
const DEFAULT_MAX_CHARS = 2000;

export interface BoardPostInput {
  slot: string;
  kind: BoardPostKind;
  text: string;
  refs: string[];
}

/** Append-only JSONL threads under <stateDir>/boards (§5.3). */
export class Board {
  readonly dir: string;
  readonly maxChars: number;

  constructor(stateDir = ".agency", options: { maxChars?: number } = {}) {
    this.dir = join(stateDir, "boards");
    this.maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  }

  private file(thread: string): string {
    if (!THREAD_PATTERN.test(thread)) throw new AgencyError(`invalid board thread ${thread}`);
    return join(this.dir, `${thread}.jsonl`);
  }

  post(thread: string, input: BoardPostInput): BoardPost {
    const file = this.file(thread);
    const text = scrub(input.text);
    if (text.length > this.maxChars) {
      throw new AgencyError(`board post exceeds ${this.maxChars} chars (${text.length})`);
    }
    const post: BoardPost = {
      ts: new Date().toISOString(),
      slot: input.slot,
      kind: input.kind,
      text,
      refs: input.refs,
    };
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(file, `${JSON.stringify(post)}\n`);
    return post;
  }

  read(thread: string): BoardPost[] {
    const file = this.file(thread);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as BoardPost);
  }

  threads(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => basename(name, ".jsonl"));
  }
}
