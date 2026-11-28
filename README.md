# agency

Ticket-driven multi-agent dev agency for [OpenCode V2](https://opencode.ai).

You initialize it once, hire named agents into a persistent roster, and every
goal becomes a run of small, dependency-aware **tickets** — each landing as a
reviewable diff on its own branch. The unit of delegation is the ticket, not
the task: small scope, cheap executors, acceptance = runnable commands, and
the git graph is the progress UI.

```
integration ──┬── tickets/feat-auth-endpoint ── (merged)
              ├── tickets/feat-session-ui    ── ▓ in progress
              └── tickets/fix-cookie-parser   ── ✓ criteria passing
```

## Install

```bash
git clone https://github.com/whoseyourdd/agency.git
cd agency && make install
```

`make install` runs the test suite, then registers the plugin **and** the
executor subagent agents in your global OpenCode config
(`~/.config/opencode/opencode.json`). Companion targets: `make uninstall`,
`make update`, `make test`.

Default roster (edit after install in the global config; every slot is a
`subagent`-mode agent pinned to `deepseek-v4.1-flash`, with captain tools,
network, and nested subagents denied):

| slot     | scope                                          | skills                                                          |
|----------|------------------------------------------------|-----------------------------------------------------------------|
| leader   | `**`                                           | orchestrator, micro-tasks, docs-writing                         |
| backend  | `server/**`                                    | clean-code, ponytail, tdd, coder                                |
| frontend | `client/**`                                    | clean-code, ponytail, design-taste-frontend, coder, components  |
| infra    | `infra/**`, `.github/**`, `docker*`, `Makefile`| clean-code, ponytail, coder                                     |

## Use

In any git repo with OpenCode running:

```
/agency-init-monorepo     # scaffold .agency/ + propose the roster (one approval)
/agency-run "<goal>"      # goal → ticket DAG → STOPS for your approval → subagent dispatch
/agency-status            # readable board (last 10 rows) + git graph
/agency-board [all]       # full ticket detail + last messages/commits (last 10, or all)
```

**Preflight**: every run validates first — git repo with commits, the
`integration` branch, GitHub login (`gh auth status`). Blockers become
blocking questions to you (approve `git init` / initial commit / branch
creation, or log in); nothing dispatches until they are answered. When logged
in, the folder name is proposed as the GitHub repo name.

**Dispatch**: executors are real subagents — the PM calls `tickets_claim`,
gets `{ agent, prompt }`, and launches the executor through its own
`subagent` tool. Child sessions appear in your session tree and report back
via `tickets_report` / `tickets_escalate`.

**Lanes**: executors may READ the whole repo but WRITE only inside their
ticket's scope; anything else (docs, another lane) goes back to the PM as a
ticket. Merges into `integration` are scheduler-only and gated by the ticket's
acceptance commands **plus** the full integration suite; out-of-scope diffs
are refused. Ticket ids are `<prefix>-<slug>` (`feat`, `fix`, `chore`,
`refactor`, `docs` — e.g. `feat-login-endpoint`); commit subjects are
`{prefix}: <short task>` (e.g. `feat: add login endpoint`).

**Recovery**: a blocked ticket is never a dead-end — `tickets_unblock`
returns it to the queue after the blocker is resolved; `tickets_pause` /
`tickets_abort` are the kill switches.

## What is in the box

| Package | Role |
|---|---|
| [`agency-core`](docs/AGENTIC.md#agency-core) | Host-free TypeScript lib: ticket store, mechanical scheduler (deps + scope lanes + specialist routing), worktrees, acceptance runner, merge gate, secret checks, board threads, audit log, preflight, cost guards. Usable headless from any agent or CI. |
| [`opencode-agency`](docs/AGENTIC.md#opencode-agency) | Thin OpenCode V2 plugin shell: 14 coordination tools, commands, subagent dispatch, shipped skills. |

Design doc: [`opencode-ticket-orchestrator.md`](opencode-ticket-orchestrator.md)
— concepts, guard rails (approval gate, escalation cap, poison pills, USD
budgets), and the full architecture.

Agent-to-agent integration (drive the agency from another agent or host):
**[docs/AGENTIC.md](docs/AGENTIC.md)**

## Status

v0.1 — core + shell complete, 44/44 headless tests green, battle-tested on a
first real run (routing, preflight, and recovery fixes landed from it). Not
yet npm-published; install is clone + `make install`.
