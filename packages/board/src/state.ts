import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { Board, TicketStore, type Attempt, type BoardPost, type Ticket } from "agency-core";

const run = promisify(execFile);

/** One commit row of `git log --all`, enough to draw the dashboard ladder. */
export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  parents: string[];
  refs: string[];
  date: string;
}

/** Everything the dashboard polls: disk truth, no extra state. */
export interface BoardState {
  generatedAt: string;
  tickets: Ticket[];
  attempts: Attempt[];
  threads: Record<string, BoardPost[]>;
  gitGraph: GitCommit[];
}

export interface BoardStateOptions {
  repoRoot: string;
  /** Defaults to `.agency`, resolved against `repoRoot`. */
  stateDir?: string;
}

export async function loadBoardState(options: BoardStateOptions): Promise<BoardState> {
  const repoRoot = resolve(options.repoRoot);
  const stateDir = resolve(repoRoot, options.stateDir ?? ".agency");
  const store = TicketStore.load(stateDir);
  const board = new Board(stateDir);
  const threads: Record<string, BoardPost[]> = {};
  for (const thread of board.threads()) threads[thread] = board.read(thread);
  return {
    generatedAt: new Date().toISOString(),
    tickets: store.tickets,
    attempts: store.attempts,
    threads,
    gitGraph: await readGitGraph(repoRoot),
  };
}

const FIELDS = "\x1f";

async function readGitGraph(repoRoot: string): Promise<GitCommit[]> {
  const pretty = ["%H", "%h", "%P", "%D", "%aI", "%s"].join(FIELDS);
  let stdout: string;
  try {
    ({ stdout } = await run(
      "git",
      ["-C", repoRoot, "log", "--all", "-n", "200", "-z", `--pretty=format:${pretty}`],
      { maxBuffer: 4 * 1024 * 1024 },
    ));
  } catch {
    // No repo yet, or no commits: the dashboard shows an empty graph.
    return [];
  }
  return stdout
    .split("\0")
    .filter((record) => record.length > 0)
    .map((record) => {
      const [hash, shortHash, parents, refs, date, subject] = record.split(FIELDS);
      return {
        hash: hash ?? "",
        shortHash: shortHash ?? "",
        parents: parents ? parents.split(" ").filter(Boolean) : [],
        refs: refs ? refs.split(", ").filter(Boolean) : [],
        date: date ?? "",
        subject: subject ?? "",
      };
    });
}
