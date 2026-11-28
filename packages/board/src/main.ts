#!/usr/bin/env tsx
import { parseArgs } from "node:util";
import { startBoardServer } from "./server.js";

const { values } = parseArgs({
  options: {
    port: { type: "string", short: "p" },
    host: { type: "string" },
    state: { type: "string" },
    repo: { type: "string" },
  },
});

const board = await startBoardServer({
  port: values.port ? Number(values.port) : undefined,
  host: values.host,
  stateDir: values.state,
  repoRoot: values.repo,
});

console.log(`board: ${board.url} (state ${values.state ?? ".agency"}, ctrl-c to stop)`);

const stop = (): void => {
  void board.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
