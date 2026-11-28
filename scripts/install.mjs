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
    ...["tickets_plan", "tickets_merge", "tickets_file_fix", "tickets_pause", "tickets_abort", "tickets_unblock", "tickets_archive"].map(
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
      slot: "coder",
      scope: ["**"],
      persona:
        "Senior software engineer. Owns the ticket end to end and stays inside its scope. " +
        "Reads the whole repo for context, writes only the ticket's lane, and states findings " +
        "in one line + evidence (file:line). UI tickets may name design skills — follow them.",
      skills: ["clean-code", "ponytail", "tdd", "coder", "components", "design-taste-frontend"],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    },
    {
      slot: "infra",
      scope: ["infra/**", ".github/**", "docker*", "Makefile", "*.yml", "*.yaml"],
      persona:
        "Senior infrastructure engineer. Owns build, CI, containers, and deployment configs. " +
        "Changes are reversible and reviewed: never touches application code (that is coder's lane) — " +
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
  leader: subagentAgent("Agency leader: on-demand planning support — drafts ticket graphs from sprint plans in a fresh context; output is a draft, the PM owns the final graph"),
  coder: subagentAgent("Agency coder executor: general implementation tickets (**), including UI work via per-ticket skills"),
  infra: subagentAgent("Agency infra executor: CI, containers, build and deploy configs (infra/**, .github/**, docker*, Makefile)"),
};
// remove slots the pre-v4 installer registered and this version replaced
delete cfg.agents.backend;
delete cfg.agents.frontend;cfg.plugins = cfg.plugins.filter((p) => {
  const pkg = typeof p === "string" ? p : p?.package;
  return !(pkg === "opencode-agency" || pkg?.endsWith("/packages/opencode-agency"));
});
cfg.plugins.push({ package: pluginPath, options });
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
console.log(`registered ${pluginPath} in ${cfgPath}`);
