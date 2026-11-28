---
id: components
name: Reusable Components
description: Build frontend components to be reused, not duplicated — composition, prop contracts, and when to extract. Use on frontend tickets.
---

# Reusable Components

Every component is written as if three more screens will use it — but made
reusable by extraction from real use, never by speculation.

## Before writing a component

1. **Search the codebase first**: does a component (or a close cousin) already
   exist? Extend or compose it instead of writing a near-duplicate. Duplicated
   UI is the frontend version of copy-pasted logic.
2. **Compose, don't fork**: variation belongs in props, children, and CSS
   tokens — not in `ComponentV2`. If you are about to copy a component and
   change two lines, extract the difference instead.

## Extraction rule

Write it twice, extract on the third use — but within a ticket, extract
immediately when the duplication is real and in-scope. An abstraction needs a
second concrete instance to be honest about its shape; one made from one use
guarantees wrong props.

## Good prop contracts

- Props name domain meaning (`variant: "primary" | "ghost"`), not
  implementation (`isBigBlue`).
- Few, flat props; booleans that multiply into a matrix become a variant.
- Children/composition over config: prefer `children` and slot composition
  over prop trees with ten optional knobs.
- Keep styling through the design system's tokens/classes; never hardcode
  values the system already has a token for.
- No side effects, no data fetching hidden inside presentational components;
  keep data ownership at the page/container level so components stay reusable.

## Consistency

- One card style, one button pair, one radius scale across the app (matches
  the design-taste "one system" rule).
- Reuse existing icons, primitives, and layout classes before adding new ones.
- A new shared component lands in the shared components directory of the
  ticket's repo layout, named after its concept, not its location.
