---
id: tdd
name: Test-Driven Development
description: Build features and fix bugs test-first — red, green, refactor. Use when a ticket's acceptance is a test command.
---

# Test-Driven Development

Red → green → refactor. The failing test is the ticket's acceptance command
made executable before the work exists.

## Cycle

1. **Red**: write the smallest failing test that names the next missing
   behavior. Run it and watch it fail for the right reason (assertion, not
   import error). Bugs start here too: reproduce the bug as a failing test
   first — it can never come back unobserved.
2. **Green**: write the minimum code that passes. Resist completeness;
   resist cleverness. Run the test, watch it pass.
3. **Refactor**: remove duplication and poor names now that behavior is
   pinned. Tests stay green; the repository formatter runs.

## Rules

- One behavior per test; test names state the behavior, not the method.
- Never write production code without a failing test asking for it.
- Never change test and implementation in the same edit while red.
- Keep the cycle minutes-long; a red test that stays red across many edits
  means the slice is too big — split it.
- Unit tests stay fast and isolated; integration tests exist, but the inner
  loop must not depend on network, disk sprawl, or sleeps.
- Existing tests are a contract: if your change breaks one, fix the root
  cause — do not edit the test to match broken behavior unless the behavior
  itself was wrong, and say so in the report.

## In tickets

The ticket's acceptance commands are your red tests' final form: before the
last commit, run them all and report exit codes with the result.
