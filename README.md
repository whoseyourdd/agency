# agency

Ticket-driven multi-agent dev agency for [OpenCode V2](https://opencode.ai).

You initialize it once, hire named agents into a persistent roster, and every
goal becomes a run of small, dependency-aware **tickets** — each landing as a
reviewable diff on its own branch. The unit of delegation is the ticket, not
the task: small scope, cheap executors, acceptance = runnable commands, and
the git graph is the progress UI.

```
main (integration) ──┬── tickets/feat-auth-endpoint ── (merged)
                     ├── tickets/feat-session-ui    ── ▓ in progress
                     └── tickets/fix-cookie-parser   ── ✓ criteria passing
```

## Install

```bash
git clone https://github.com/whoseyourdd/agency.git
cd agency && make install
```

`make install` runs the test suite, then registers the plugin in your global
OpenCode config (`~/.config/opencode/opencode.json`). Companion targets:
`make uninstall`, `make update`, `make test`.

Default roster (edit after install in the global config):

| slot     | scope       | skills                                          | model                  |
|----------|-------------|-------------------------------------------------|------------------------|
| leader   | `**`        | orchestrator, micro-tasks                       | deepseek-v4.1-flash    |
| backend  | `server/**` | clean-code, ponytail, tdd, coder                | deepseek-v4.1-flash    |
| frontend | `client/**` | clean-code, ponytail, design-taste-frontend, coder, components | deepseek-v4.1-flash |

## Use

In any git repo with OpenCode running:

```
/agency-init-monorepo     # scaffold .agency/ + propose the leader/backend/frontend roster (one approval)
/agency-run "<goal>"      # goal → ticket DAG → STOPS for your approval → mechanical scheduling
/agency-status            # board summary + git graph
```

Nothing spawns before you approve the ticket graph. Executors work in
worktrees, commit to `tickets/<ticket-id>` branches, and only the scheduler
merges into the integration branch — gated by the ticket's acceptance commands
**plus** the full integration suite. Ticket ids are `<prefix>-<slug>`
(`feat`, `fix`, `chore`, `refactor`, `docs`); commit subjects are
`{prefix}: <short task>` (e.g. `feat: add login endpoint`).

## What is in the box

| Package | Role |
|---|---|
| [`agency-core`](docs/AGENTIC.md#agency-core) | Host-free TypeScript lib: ticket store, mechanical scheduler, worktrees, acceptance runner, merge gate, secret checks, board threads, audit log, cost guards. Usable headless from any agent or CI. |
| [`opencode-agency`](docs/AGENTIC.md#opencode-agency) | Thin OpenCode V2 plugin shell: 13 coordination tools + kill switches, commands, durable executor slots, shipped skills. |

Design doc: [`opencode-ticket-orchestrator.md`](opencode-ticket-orchestrator.md)
— concepts, guard rails (approval gate, escalation cap, poison pills, USD
budgets), and the full architecture.

Agent-to-agent integration (drive the agency from another agent or host):
**[docs/AGENTIC.md](docs/AGENTIC.md)**

## Status

v0.1 — core + shell complete, 38/38 headless tests green. Not yet
npm-published; install is clone + `make install`.
