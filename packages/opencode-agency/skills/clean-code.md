---
id: clean-code
name: Clean Code
description: Make code communicate intent at a glance while preserving behavior. Use when writing or refactoring code in a ticket.
---

# Clean Code

Make code communicate its intent at a glance. Formatting alone is not enough:
name values by meaning, give each field one line, and split responsibilities
across clear boundaries.

## Workflow

1. Inspect before editing: language, build/test commands, formatter, linter,
   local conventions. Trace the code path and nearby callers/tests. Preserve
   unrelated user changes.
2. Baseline: run the smallest relevant tests before editing when practical.
   Record behavior that must stay unchanged: public APIs, serialized data,
   error behavior, ordering, side effects.
3. Run the repository formatter first; never reformat unrelated files.
4. Refactor for readability: meaningful names for complex values, expand nested
   literals one field per line, split expressions at semantic boundaries,
   extract helpers only when they name a real concept, prefer early returns,
   rename vague variables (`data`, `value`, `result`) to domain names.
5. Structure: files named after their main concept; split when unrelated
   responsibilities make navigation harder — never for line count alone.
   Keep public/serialized names stable unless compatibility is handled.
6. Generated code: find the generator, regenerate; never hand-edit.
7. Verify: formatter checks, lint/typecheck, relevant tests. Review the diff
   for accidental semantic changes and churn.

## Restraint

- Preserve behavior unless explicitly asked to change it.
- No abstractions used only once unless the name materially aids comprehension.
- No new formatter/parser frameworks when the existing toolchain suffices.
- Keep the diff focused on the readability problem at hand.

## Report

State briefly: what structure changed, what behavior was preserved,
verification commands and results, anything skipped.
