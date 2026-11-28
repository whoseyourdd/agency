---
id: docs-writing
name: Docs Writing
description: Write and maintain project docs (README, guides, API references) as reviewable docs- tickets. Use when planning or writing documentation.
---

# Docs Writing

Docs are code with one reader: the newcomer. Every doc is a `docs-` ticket
with the same review discipline as a diff.

## Ticket discipline

- Docs changes are tickets too: `docs-<slug>`, scope limited to the files it
  touches (`docs/**`, `README.md`), acceptance runnable where possible —
  e.g. `test -f README.md`, a link checker, a doc-code snippet test.
- Docs live next to what they document; a README at the root, guides in
  `docs/`, module docs beside the module. Never one giant wiki file.

## Writing rules

1. **Audience first**: decide who reads it and what they must do after reading
   (install, run, integrate, debug). State that in the first sentence.
2. **One purpose per doc**: README = what it is + install + first command;
   guide = one task end to end; reference = exact API surface. No doc does all three.
3. **Show, don't describe**: every claim gets a runnable command or code block;
   every command is copy-paste ready and was actually run against the current code.
4. **Keep it true**: docs drift is a bug. Any ticket that changes behavior the
   docs describe files a docs- ticket in the same run — behavior and its doc
   land together or the doc ticket blocks the behavior's merge.
5. **Structure over prose**: short sections with verb headings, tables for
   options, lists for steps; no marketing adjectives, no filler.
6. **English only** (one authoring language, §5.3), consistent terminology —
   one concept, one name, everywhere.

## Review checklist

- A newcomer can go from zero to the first successful command using only
  this doc.
- Every command/code block matches the current code (run them).
- No orphaned docs: nothing references removed flags, renamed tickets, or
  old flows.
