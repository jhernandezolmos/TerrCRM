// Licence gate: production dependencies must be permissive. Fails CI on anything else (AGPL/GPL/BUSL/SSPL/unknown).
import { execFileSync } from "node:child_process";

const ALLOWED = new Set([
  "MIT", "MIT-0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "BlueOak-1.0.0",
  "CC0-1.0", "CC-BY-4.0", "Unlicense", "Python-2.0", "MPL-2.0",
]);
const IGNORE_PREFIX = ["@terr/", "terr@"];

import { readdirSync, existsSync } from "node:fs";

// pnpm workspaces: scan every workspace package (production deps only), merged.
const dirs = ["packages", "apps"].flatMap((root) => readdirSync(root).map((d) => `${root}/${d}`)).concat(["infra"]);
const pkgs = {};
for (const dir of dirs.filter((d) => existsSync(`${d}/package.json`))) {
  const out = execFileSync(
    "npx",
    ["--no-install", "license-checker-rseidelsohn", "--start", dir, "--production", "--json", "--excludePrivatePackages"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  Object.assign(pkgs, JSON.parse(out));
}
const isOk = (lic) => {
  const s = String(lic).replace(/[()*]/g, "").trim();
  if (ALLOWED.has(s)) return true;
  if (s.includes(" OR ")) return s.split(" OR ").some((p) => ALLOWED.has(p.trim()));
  if (s.includes(" AND ")) return s.split(" AND ").every((p) => ALLOWED.has(p.trim()));
  return false;
};

const bad = Object.entries(pkgs)
  .filter(([name]) => !IGNORE_PREFIX.some((p) => name.startsWith(p)))
  .filter(([, info]) => !isOk(info.licenses));

// Fail closed: scanning nothing is a broken gate, not a pass.
if (Object.keys(pkgs).length === 0) {
  console.error("Licence gate FAILED: no packages scanned");
  process.exit(1);
}
if (bad.length) {
  console.error("Licence gate FAILED:");
  for (const [name, info] of bad) console.error(`  ${name}: ${info.licenses}`);
  process.exit(1);
}
console.log(`Licence gate OK (${Object.keys(pkgs).length} production packages checked)`);
