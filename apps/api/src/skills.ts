// Agent skills, official AI SDK pattern (https://ai-sdk.dev/cookbook/guides/agent-skills):
// each skill is a folder with a SKILL.md (YAML frontmatter: name, description).
// Discovery reads only name+description into the turn instructions; the full
// body loads on demand through the loadSkill tool. Node-only module: import it
// from route scope, or dynamic-import it inside step bodies - never from
// workflow scope.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type SkillMeta = { name: string; description: string; path: string };

const skillsDir = () => process.env.SKILLS_DIR ?? path.resolve(process.cwd(), "skills");

function parseFrontmatter(content: string): { name: string; description: string } | null {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m?.[1]) return null;
  const name = m[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = m[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
  if (!name || !description) return null;
  return { name, description };
}

// First skill with a given name wins, so later directories can be overridden
// by earlier ones if multiple roots are ever scanned.
export async function discoverSkills(): Promise<SkillMeta[]> {
  let entries;
  try { entries = await readdir(skillsDir(), { withFileTypes: true }); } catch { return []; }
  const skills: SkillMeta[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(skillsDir(), e.name);
    try {
      const fm = parseFrontmatter(await readFile(path.join(dir, "SKILL.md"), "utf8"));
      if (!fm || seen.has(fm.name)) continue;
      seen.add(fm.name);
      skills.push({ ...fm, path: dir });
    } catch { /* skip folders without a valid SKILL.md */ }
  }
  return skills;
}

// Catalog only: names + descriptions. Bodies stay out of context until loaded.
export function buildSkillsPrompt(skills: SkillMeta[]): string {
  if (!skills.length) return "";
  const list = skills.map((s) => `- ${s.name}: ${s.description}`).join("\n");
  return [
    "## スキル",
    "ユーザーの依頼がスキルの説明に合うときは loadSkill ツールでその手順書を読み込んでから作業してください。",
    "",
    "利用できるスキル:",
    list,
  ].join("\n");
}

export function stripFrontmatter(content: string): string {
  const m = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return m ? content.slice(m[0].length).trim() : content.trim();
}

export async function readSkillBody(skillDir: string): Promise<string> {
  return stripFrontmatter(await readFile(path.join(skillDir, "SKILL.md"), "utf8"));
}
