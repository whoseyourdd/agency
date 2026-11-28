import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { TeamSlot } from "./types.js";

interface RosterFile {
  version: number;
  slots: TeamSlot[];
}

/** Persisted hires (`<stateDir>/roster.yaml`); undefined when the agency has never been hired. */
export function loadRoster(file: string): TeamSlot[] | undefined {
  if (!existsSync(file)) return undefined;
  const data = parseYaml(readFileSync(file, "utf8")) as RosterFile | TeamSlot[] | null;
  return Array.isArray(data) ? data : (data?.slots ?? []);
}

export function saveRoster(file: string, slots: TeamSlot[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const data: RosterFile = { version: 1, slots };
  writeFileSync(file, stringifyYaml(data));
}
