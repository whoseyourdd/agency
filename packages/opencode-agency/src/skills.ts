import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AgencyContext } from "./host.js";

interface SkillMd {
  id: string;
  name: string;
  description: string;
  content: string;
}

/** Parse the minimal frontmatter our shipped skills use (id/name/description + body). */
function parseSkillMd(file: string): SkillMd {
  const raw = readFileSync(file, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`skill ${file}: missing frontmatter`);
  const meta = Object.fromEntries(
    m[1]
      .split("\n")
      .map((line) => line.split(/:\s(.*)$/s).slice(0, 2))
      .filter((kv) => kv.length === 2),
  );
  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    content: m[2].trim(),
  };
}

/**
 * Register the skills shipped with the plugin (`skills/*.md`) so slot skill
 * references resolve. Persons/slots bind ids; content loads on demand (§5.2).
 * Defers to already-registered skills: if the user has `ponytail` etc.
 * installed, their copy wins and we ship nothing for that id. Existence is
 * checked via editor.get() inside the transform — host skill-list shapes vary.
 */
export async function registerSkills(ctx: AgencyContext): Promise<void> {
  const dir = join(import.meta.dirname, "..", "skills");
  const skills = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => parseSkillMd(join(dir, f)));
  await ctx.skill.transform((editor) => {
    for (const s of skills) {
      if (editor.get?.(s.id)) continue; // already registered: installed copy wins
      editor.add({
        id: s.id,
        name: s.name,
        description: s.description,
        path: join(dir, `${s.id}.md`),
        content: s.content,
      });
    }
  });
}
