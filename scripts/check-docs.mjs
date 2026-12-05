// Docs check: every relative Markdown link in the repo's own docs points at a file that exists.
// docs/reference (external handovers) and docs/archive (superseded) are not checked.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "cdk.out", "coverage"]);
const SKIP = ["docs/reference", "docs/archive"];
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d)) {
    const p = d === "." ? e : join(d, e);
    if (SKIP_DIRS.has(e) || SKIP.some((s) => p === s || p.startsWith(`${s}/`))) continue;
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".md")) files.push(p);
  }
};
walk(".");

const broken = [];
for (const f of files) {
  const text = readFileSync(f, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = target.split("#")[0].replace(/:\d+$/, "");
    if (path && !existsSync(join(dirname(f), path))) broken.push(`${f} -> ${target}`);
  }
}
if (broken.length) {
  console.error(`Docs check FAILED (broken links):\n  ${broken.join("\n  ")}`);
  process.exit(1);
}
console.log(`Docs check OK (${files.length} files)`);
