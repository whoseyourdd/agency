import { spawn } from "node:child_process";

const MAX_LINE = 4_000;

/** Keeps only the last N lines so malicious test output cannot flood the board (§8.1, §8.4). */
class Tail {
  private lines: string[] = [];
  private partial = "";

  constructor(private readonly maxLines: number) {}

  push(chunk: string): void {
    this.partial += chunk;
    let newline = this.partial.indexOf("\n");
    while (newline >= 0) {
      this.add(this.partial.slice(0, newline));
      this.partial = this.partial.slice(newline + 1);
      newline = this.partial.indexOf("\n");
    }
    if (this.partial.length > MAX_LINE) this.partial = this.partial.slice(-MAX_LINE);
  }

  private add(line: string): void {
    this.lines.push(line.slice(0, MAX_LINE));
    if (this.lines.length > this.maxLines) this.lines.shift();
  }

  text(): string {
    const lines = [...this.lines];
    if (this.partial.length > 0) lines.push(this.partial.slice(0, MAX_LINE));
    return lines.slice(-this.maxLines).join("\n");
  }
}

export interface AcceptanceOptions {
  timeoutSec: number;
}

export interface CommandResult {
  command: string;
  code: number | null;
  timedOut: boolean;
  output: string;
}

export interface AcceptanceResult {
  ok: boolean;
  results: CommandResult[];
  failed?: CommandResult;
  finding?: string;
}

/** Run one PM-authored command with a hard timeout; the whole process group is killed. */
export function runCommand(
  command: string,
  cwd: string,
  timeoutSec: number,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd, detached: true });
    const tail = new Tail(50);
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;

    const finish = (code: number | null, timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ command, code, timedOut, output: tail.text() });
    };

    child.stdout?.on("data", (chunk) => tail.push(String(chunk)));
    child.stderr?.on("data", (chunk) => tail.push(String(chunk)));
    child.on("error", (error) => {
      tail.push(String(error));
      finish(null, false);
    });
    child.on("close", (code) => finish(code, false));

    timer = setTimeout(
      () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // process already gone
          }
        }
        finish(null, true);
      },
      Math.max(1, timeoutSec * 1_000),
    );
  });
}

/** Execute criteria sequentially; stop at the first failure. */
export async function runAcceptance(
  commands: string[],
  cwd: string,
  options: AcceptanceOptions,
): Promise<AcceptanceResult> {
  const results: CommandResult[] = [];
  for (const command of commands) {
    const result = await runCommand(command, cwd, options.timeoutSec);
    results.push(result);
    if (result.code !== 0) {
      const status = result.timedOut ? `timeout after ${options.timeoutSec}s` : `exit ${result.code}`;
      return {
        ok: false,
        results,
        failed: result,
        finding: `acceptance failed: ${command} (${status})\n${result.output}`.slice(0, 2000),
      };
    }
  }
  return { ok: true, results };
}
