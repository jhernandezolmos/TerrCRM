// Validates .claude/skills/*/SKILL.md for BOTH loaders that read them:
//  - Claude Code (front matter name + description)
//  - the Terr coding app (crates/agent-core/src/skills.rs): single-line `name:`/`description:`,
//    description <= 300 chars (else truncated), body <= 16 KiB (else truncated), name must not be a
//    built-in slash command (plan, compact, clear, fork), first folder wins on duplicates.
import { readdirSync, readFileSync, statSync } from "node:fs";

const ROOT = ".claude/skills";
const BUILTINS = new Set(["plan", "compact", "clear", "fork"]);
const errors = [];
const names = new Set();

for (const folder of readdirSync(ROOT).sort()) {
  const dir = `${ROOT}/${folder}`;
  if (!statSync(dir).isDirectory()) continue;
  const where = `${dir}/SKILL.md`;
  let text;
  try {
    text = readFileSync(where, "utf8");
  } catch {
    errors.push(`${dir}: missing SKILL.md`);
    continue;
  }
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) {
    errors.push(`${where}: needs front matter between --- lines`);
    continue;
  }
  const [, head, body] = m;
  const field = (k) => head.split("\n").find((l) => l.startsWith(`${k}:`))?.slice(k.length + 1).trim().replace(/^["']|["']$/g, "");
  const name = field("name");
  const description = field("description");
  if (!name) errors.push(`${where}: no name`);
  else {
    if (name !== folder) errors.push(`${where}: name "${name}" must equal folder "${folder}"`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) errors.push(`${where}: name must be lowercase letters, digits and dashes`);
    if (BUILTINS.has(name)) errors.push(`${where}: "${name}" clashes with a Terr built-in command`);
    if (names.has(name)) errors.push(`${where}: duplicate name "${name}"`);
    names.add(name);
  }
  if (!description) errors.push(`${where}: no description (agents pick skills by it)`);
  else if (description.length > 300) errors.push(`${where}: description is ${description.length} chars (max 300)`);
  if (Buffer.byteLength(body, "utf8") > 16 * 1024) errors.push(`${where}: body over 16 KiB`);
  if (body.trim().length < 50) errors.push(`${where}: body is nearly empty`);
}

if (errors.length) {
  console.error(`Skills check FAILED:\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
if (names.size === 0) {
  console.error("Skills check FAILED: no skills found");
  process.exit(1);
}
console.log(`Skills check OK (${names.size} skills)`);
