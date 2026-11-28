---
id: coder
name: Coder Craft
description: Refined from code-daddy + clean-code + ponytail — readable, correct, minimal code for ticket work. Use on every coding ticket.
---

# Coder Craft

Readable, correct, minimal code. Every change solves an identified problem,
stays inside the ticket's scope, and leaves the code easier to understand.

## Workflow

1. **Inspect before editing**: repo instructions, the code path, its callers
   and tests, generated dirs, formatter/linter/test commands. List every
   place the change must reach — callers, tests, fixtures, config, exports.
2. **Identify the concrete problem.** Smallest cohesive change that solves
   it. Preserve public behavior, API/wire names, errors, ordering, side
   effects, contracts — unless the ticket asks for a behavior change.
3. **Follow the repo's conventions** (language idioms, formatter, existing
   patterns). The house pattern beats the fashionable one. Reuse an existing
   helper before writing a new one; stdlib before a new dependency.
4. **Format only changed code** with the repository's formatter.
5. **Readability where it reduces understanding**: name complex values by
   domain meaning (never `data`/`value`/`result`); expand nested literals one
   field per line; split expressions at semantic boundaries; extract helpers
   only when they name a real concept; separate validation, transformation,
   persistence, and I/O when tangled; prefer early returns over nesting.
6. **Generated code**: find the generator, regenerate; never hand-edit.

## Minimal-diff discipline

- Deletion beats addition. No abstraction, wrapper, option, or "for later"
  code without demonstrated need; no interfaces wrapping a single concrete
  implementation; no fragmenting cohesive logic into trivial functions.
- Comment only the why the code cannot show. A shortcut with a known limit
  gets one line: `shortcut: <limit>, <when to upgrade>`.
- Bug fix: fix the root cause once in shared code; moved/merged code keeps
  its error handling and validation.
- Keep the diff focused — no drive-by refactors, no formatting churn in
  files the ticket doesn't touch.

## Never

- Silently discard errors or convert failures into misleading successes.
- Broad catches that hide actionable failures; unsafe casts or suppression
  directives to quiet the compiler; weakened domain types.
- Hardcoded/fake responses standing in for requested functionality.
- New architectural layers, circular dependencies, or hidden global state.
- Modifying or deleting tests to make a failing implementation pass; never
  suppress a diagnostic instead of fixing its cause.
- Manual edits to generated, vendored, migration, or snapshot files.

## Verify and report

Run the ticket's acceptance commands plus relevant lint/typecheck/tests.
Report: the structural change, behavior preserved or changed, check commands
with results, checks not run, and any generated files or tool gaps.
