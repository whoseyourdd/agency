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

The agency ships minimal. The **project-manager** is your main OpenCode session:
it reads the goal, drafts the ticket DAG, stages it for your approval, and owns
`.agency/tickets.yaml`. Executor slots are hired on demand — `agency hire` has
the PM draft the persona and you approve it; nothing spawns until the slot's
first ticket is claimed. After install the global config offers two executors
(every slot is a `subagent`-mode agent pinned to a concrete provider + model,
with captain tools, network, and nested subagents denied):

| slot  | scope                                           | skills                                                             |
|-------|-------------------------------------------------|--------------------------------------------------------------------|
| coder | `**`                                            | clean-code, ponytail, tdd, coder, components, design-taste-frontend |
| infra | `infra/**`, `.github/**`, `docker*`, `Makefile` | clean-code, ponytail, coder                                        |

The `leader` agent stays available to the PM as on-demand planning support: for
sprint-scale goals it drafts a ticket graph in a fresh context; the draft is
data and the PM owns the final graph.

**Skills ride on tickets.** A ticket may name skill ids (`skills:`); the
scheduler routes it to a matching slot, and the executor prompt carries only
those procedures — shipped skills inline their content, host-installed folder
skills get a pointer to their `SKILL.md`. UI tickets, for example, name
`design-taste-frontend`, installed per workspace rather than shipped:

```bash
npx skills add https://github.com/leonxlnx/taste-skill --skill design-taste-frontend
```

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

## Dashboard

`make board` starts the local web dashboard at <http://127.0.0.1:4317>. It
reads `.agency/tickets.yaml`, the board threads, and `git log --all`; the
browser polls `/api/state` every 3 s, so an idle board costs no model tokens.

Panels: ticket status columns with a completion bar, the recent git graph,
per-ticket and run spend against the guard caps, and a live session panel. The
session panel can create OpenCode sessions and send prompts you type; those
prompts are the only model calls the board can cause. Session and cost panels
need OpenCode running (`OPENCODE_URL`, default `http://127.0.0.1:4096`);
without it they show as unavailable while the rest of the board keeps working.
Stop with ctrl-c.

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

v0.1 — core + shell complete, 45/45 headless tests green, battle-tested on a
first real run (routing, preflight, and recovery fixes landed from it). Not
yet npm-published; install is clone + `make install`. Next up: a review lane
(`reviewer` slot + fresh-context diff review feeding FIX tickets) and a PM
research skill.
