import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commit } from "./git.js";
import { AgencyError } from "./types.js";

export class SecretDetectedError extends AgencyError {}

interface SecretPattern {
  name: string;
  pattern: RegExp;
  /** Filename-only patterns apply to the path, not the file body. */
  pathOnly?: boolean;
}

const PATTERNS: SecretPattern[] = [
  { name: "env-file", pattern: /(?:^|\/)\.env(?:\.[^/]*)?$/, pathOnly: true },
  {
    name: "private-key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "github-token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: "github-pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  {
    name: "generic-api-key",
    pattern:
      /(?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9_\-+/=]{16,}/i,
  },
];

export interface SecretHit {
  file: string;
  pattern: string;
}

function globalPattern(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return new RegExp(pattern.source, flags);
}

/** Scan changed/staged files (names + contents) before a commit is accepted (§8.4). */
export function checkFiles(cwd: string, files: string[]): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const file of files) {
    const name = file.replace(/\\/g, "/");
    for (const entry of PATTERNS) {
      if (entry.pathOnly && entry.pattern.test(name)) {
        hits.push({ file, pattern: entry.name });
      }
    }
    let content: string;
    try {
      content = readFileSync(join(cwd, file), "utf8");
    } catch {
      continue;
    }
    for (const entry of PATTERNS) {
      if (!entry.pathOnly && entry.pattern.test(content)) {
        hits.push({ file, pattern: entry.name });
      }
    }
  }
  return hits;
}

export function assertNoSecrets(cwd: string, files: string[]): void {
  const hits = checkFiles(cwd, files);
  if (hits.length > 0) {
    throw new SecretDetectedError(
      `secret detected: ${hits.map((hit) => `${hit.pattern} in ${hit.file}`).join(", ")}`,
    );
  }
}

/** Commit helper that rejects secret-looking content first. */
export async function commitChecked(
  cwd: string,
  message: string,
  files: string[],
): Promise<string> {
  assertNoSecrets(cwd, files);
  return commit(cwd, message, files);
}

/** Scrub secret-looking strings from board/log text before storage (§8.4). */
export function scrub(text: string): string {
  let output = text;
  for (const entry of PATTERNS) {
    output = output.replace(globalPattern(entry.pattern), `[REDACTED:${entry.name}]`);
  }
  return output;
}
