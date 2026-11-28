#!/usr/bin/env node
// Removes the opencode-agency entry from the global OpenCode config (mirror of install.mjs).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = join(homedir(), ".config", "opencode");

let cfgPath = join(dir, "opencode.json");
if (!existsSync(cfgPath) && existsSync(join(dir, "opencode.jsonc"))) cfgPath = join(dir, "opencode.jsonc");
if (!existsSync(cfgPath)) {
  console.error(`no config at ${cfgPath} — nothing to remove`);
  process.exit(0);
}
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
if (!Array.isArray(cfg.plugins)) process.exit(0);
const before = cfg.plugins.length;
cfg.plugins = cfg.plugins.filter((p) => {
  const pkg = typeof p === "string" ? p : p?.package;
  const ours = pkg === "opencode-agency" || pkg?.endsWith("/packages/opencode-agency") ||
    pkg === join(repoRoot, "packages", "opencode-agency");
  return !ours;
});
if (cfg.plugins.length === before) {
  console.log("agency plugin not registered — nothing to remove");
  process.exit(0);
}
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
console.log(`removed agency plugin from ${cfgPath}`);
