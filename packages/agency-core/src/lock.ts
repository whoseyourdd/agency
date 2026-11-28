import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { AgencyError } from "./types.js";

export class LockHeldError extends AgencyError {}

export interface LockInfo {
  pid: number;
  /** ISO timestamp of the last writer heartbeat. */
  heartbeat: string;
}

const DEFAULT_STALE_SEC = 120;

/** Single-writer lockfile with PID + heartbeat; a stale lock is detectable and breakable (§9). */
export class StateLock {
  constructor(
    readonly file: string,
    readonly staleAfterSec = DEFAULT_STALE_SEC,
  ) {}

  read(): LockInfo | undefined {
    if (!existsSync(this.file)) return undefined;
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as Partial<LockInfo>;
      if (typeof data.pid !== "number" || typeof data.heartbeat !== "string") return undefined;
      return { pid: data.pid, heartbeat: data.heartbeat };
    } catch {
      // A corrupt lockfile is treated as stale so a crashed writer cannot block forever.
      return undefined;
    }
  }

  isStale(now: number = Date.now()): boolean {
    const info = this.read();
    if (!info) return existsSync(this.file);
    const beat = Date.parse(info.heartbeat);
    return !Number.isFinite(beat) || now - beat > this.staleAfterSec * 1_000;
  }

  /** Create the lock exclusively; a live lock throws, a stale one is broken and replaced. */
  acquire(now: number = Date.now()): LockInfo {
    mkdirSync(dirname(this.file), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.file, "wx");
        const info: LockInfo = { pid: process.pid, heartbeat: new Date(now).toISOString() };
        writeSync(fd, JSON.stringify(info));
        closeSync(fd);
        return info;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!this.isStale(now)) {
          const held = this.read();
          throw new LockHeldError(`state locked by pid ${held?.pid ?? "unknown"} (${this.file})`);
        }
        this.break();
      }
    }
    throw new LockHeldError(`could not acquire ${this.file}`);
  }

  /** Refresh the heartbeat; the holder calls this on a timer. */
  heartbeat(now: number = Date.now()): LockInfo {
    const info: LockInfo = { pid: process.pid, heartbeat: new Date(now).toISOString() };
    writeFileSync(this.file, JSON.stringify(info));
    return info;
  }

  release(): void {
    this.break();
  }

  /** Remove the lockfile unconditionally (stale recovery or owner release). */
  break(): void {
    try {
      unlinkSync(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
