---
id: micro-tasks
name: Micro-Task Decomposition
description: Convert a big task or goal into small, dependency-aware, command-verifiable micro tasks (tickets). Use when planning a run.
---

# Micro-Task Decomposition

Turn every big goal into tickets so small that each lands as one reviewable
diff a human can read in one sitting.

## The size rule

If you cannot express the ticket's success as **1–3 runnable acceptance
commands**, the ticket is too big — split it again. Acceptance is commands
with exit codes, not prose judgment (`prose: true` is rare and flagged).

## Decomposition procedure

1. State the goal as the final integration-test command that would prove it
   done. Work backwards from that proof.
2. Slice along reviewable changes, not architectural layers: each ticket is a
   change a reviewer reads as one diff — a endpoint, a fix, a migration, one
   wiring step.
3. Order with explicit `deps`: a dependent ticket builds on its deps' merged
   branches and must compile on real code.
4. Scope each ticket with file/dir globs it may touch (`scope:`). Scopes of
   parallel tickets must not intersect — that is what makes them parallel-safe.
5. Plan for failure: where is the first place a prerequisite might be missing?
   Expect FIX tickets; leave room in the graph for them.

## Tests

A ticket is right-sized when:
- one executor finishes it in one short sitting;
- the diff reads like a good PR (one purpose, no drive-by changes);
- its acceptance commands fail before the change and pass after;
- nothing outside its `scope` needs to change.

If two tickets always land together or one is meaningless without the other,
merge them. If a ticket has more than ~3 `deps`, the graph is wrong — find the
real grouping.

## Frontend tickets: logic vs visual

Pick the acceptance by what the ticket changes — never fake one:

- **Logic UI** (state, forms, data flow, computed display): acceptance is a
  component test or e2e command (`pnpm test client/.../x.test.tsx`,
  `pnpm e2e login.spec.ts`). TDD applies; the failing test is written first.
- **Visual/layout** (composition, styling, responsiveness): acceptance is the
  design-check command (design-taste gate/checker), not a unit test. Do not
  write markup-assertion "tests" to simulate TDD — that is test theater and
  worse than no test.
- **Mixed**: split it — one logic ticket with a test acceptance, one visual
  ticket with the design check.
