#!/usr/bin/env node
// Registers opencode-agency in the user's global OpenCode config.
// Idempotent: an existing agency entry (by package path suffix or name) is replaced, not duplicated.
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginPath = join(repoRoot, "packages", "opencode-agency");
const dir = join(homedir(), ".config", "opencode");

// Prefer the plain-JSON variant (this repo's targets); fall back to .jsonc, else create .json
let cfgPath = join(dir, "opencode.json");
if (!existsSync(cfgPath) && existsSync(join(dir, "opencode.jsonc"))) cfgPath = join(dir, "opencode.jsonc");

const subagentAgent = (description) => ({
  description,
  mode: "subagent",
  model: { providerID: "opencode-go", model: "deepseek-v4.1-flash" },
  permissions: [
    // executors never plan/merge/pause; network denied by default (§8.3)
    ...["tickets_plan", "tickets_merge", "tickets_file_fix", "tickets_pause", "tickets_abort", "tickets_unblock"].map(
      (name) => ({ action: "tool", resource: `agency_${name}`, effect: "deny" }),
    ),
    { action: "webfetch", resource: "*", effect: "deny" },
    { action: "websearch", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
  ],
});

const options = {
  stateDir: ".agency",
  integrationBranch: "integration",
  slots: [
    {
      slot: "leader",
      scope: ["**"],
      skills: ["orchestrator", "micro-tasks", "docs-writing"],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    },
    {
      slot: "backend",
      scope: ["server/**"],
      skills: ["clean-code", "ponytail", "tdd", "coder"],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    },
    {
      slot: "frontend",
      scope: ["client/**"],
      skills: ["clean-code", "ponytail", "design-taste-frontend", "coder", "components"],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    },
    {
      slot: "infra",
      scope: ["infra/**", ".github/**", "docker*", "Makefile", "*.yml", "*.yaml"],
      persona:
        "Senior infrastructure engineer. Owns build, CI, containers, and deployment configs. " +
        "Changes are reversible and reviewed: never touches application code (that is backend/frontend's lane) — " +
        "out-of-scope needs go back to the PM as a ticket. States findings in one line + evidence (file:line).",
      skills: ["clean-code", "ponytail", "coder"],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    },
  ],
};

let cfg = {};
if (existsSync(cfgPath)) {
  const raw = readFileSync(cfgPath, "utf8");
  try {
    cfg = JSON.parse(raw);
  } catch {
    console.error(`Cannot edit ${cfgPath}: not valid JSON (JSONC with comments must be edited by hand).`);
    process.exit(1);
  }
} else {
  if (!existsSync(dir)) {
    console.error(`${dir} does not exist — is OpenCode installed and has it run once?`);
    process.exit(1);
  }
}
if (!Array.isArray(cfg.plugins)) cfg.plugins = [];
// Subagent agents the PM launches per slot (child sessions, visible in the tree).
cfg.agents = {
  ...cfg.agents,
  leader: subagentAgent("Agency leader: plans goals into ticket graphs and coordinates runs"),
  backend: subagentAgent("Agency backend executor: server/** tickets (clean code, ponytail, tdd)"),
  frontend: subagentAgent("Agency frontend executor: client/** tickets (design taste, components)"),
  infra: subagentAgent("Agency infra executor: CI, containers, build and deploy configs (infra/**, .github/**, docker*, Makefile)"),
};cfg.plugins = cfg.plugins.filter((p) => {
  const pkg = typeof p === "string" ? p : p?.package;
  return !(pkg === "opencode-agency" || pkg?.endsWith("/packages/opencode-agency"));
});
cfg.plugins.push({ package: pluginPath, options });
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
console.log(`registered ${pluginPath} in ${cfgPath}`);
