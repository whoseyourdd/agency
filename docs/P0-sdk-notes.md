# P0 — SDK verification notes (locked)

Date: 2026-11-28. Source: https://opencode.ai/docs/build/plugins + /build/plugins/server (V2).

## Exact APIs used in P3

- Plugin: `import { Plugin } from "@opencode/plugin"` → `Plugin.define({ id, setup(ctx) })`. Options: `ctx.options`.
- Tools: `await ctx.tool.transform((e) => { e.namespace({ name, description }); e.add({ name, description, input, options: { namespace, codemode: true }, execute: async (input, context) => ({ content }) }) })`. `context.signal` for cancellation.
- Commands: `await ctx.command.transform((e) => e.add({ name, description, execute: async ({ sessionID, prompt, delivery }) => {} }))`.
- Executor sessions (slot durability): `ctx.session.create({ title })` → `ctx.session.switchModel({ sessionID, model: { providerID, id } })` → `ctx.session.prompt({ sessionID, text })` → `ctx.session.wait({ sessionID })`. Continuable by sessionID — confirms §5.1 slot durability.
- Completion wake: `ctx.event.subscribe({ types: [...], signal })` — AsyncIterable of typed events.
- Cleanup: `setup` may return a cleanup function.

## Locked decision: worktrees

Core-lib-managed git worktrees (`git worktree add/remove` via CLI). Not opencode's `ctx.worktree.*` — those require projectID + canonical-checkout plugin activation, which breaks headless P1/P2 tests. Single mode only (§12: mixing modes is a bug source).

## Executor model (§14.4, human-approved)

- Slots pin `provider: "opencode-go", model: "deepseek-v4.1-flash"` ($0.15/Mtok in, $0.60/Mtok out).
