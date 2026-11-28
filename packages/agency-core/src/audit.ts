import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type AuditEventType = "claim" | "update" | "merge" | "escalate" | "block" | "guard-trip";

export interface AuditEvent {
  ts: string;
  type: AuditEventType;
  ticket?: string;
  attempt_id?: string;
  slot?: string;
  from?: string;
  to?: string;
  note?: string;
  refs?: string[];
  [key: string]: unknown;
}

/** Append-only JSONL log; every store/scheduler mutation lands here (§8.6). */
export class AuditLog {
  constructor(readonly file: string) {}

  append(event: Omit<AuditEvent, "ts"> & { ts?: string }): AuditEvent {
    const full = { ...event, ts: event.ts ?? new Date().toISOString() } as AuditEvent;
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(full)}\n`);
    return full;
  }

  events(): AuditEvent[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as AuditEvent);
  }
}
