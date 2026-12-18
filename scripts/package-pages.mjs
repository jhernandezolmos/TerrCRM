// Run after the production web build with Node 26 (or node --experimental-strip-types).
// Creates a standalone response for managed PHP hosting. No config, env or user data is read.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateFrame } from "../apps/api/src/page-frame.ts";
const [parent,output] = process.argv.slice(2);
if(!parent||!output)throw new Error("Usage: node scripts/package-pages.mjs <CRM origin> <new output directory>");
const target=resolve(output);
const frame=generateFrame(readFileSync(new URL("../apps/web/dist/page-frame.js",import.meta.url),"utf8"),parent);
mkdirSync(target,{mode:0o700});
const response=[
  "<?php",
  "if (!in_array($_SERVER['REQUEST_METHOD'], ['GET','HEAD'], true) || parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) !== '/') { http_response_code(404); exit; }",
  ...Object.entries(frame.headers).map(([k,v])=>`header(${JSON.stringify(k+": "+v)});`),
  `if ($_SERVER['REQUEST_METHOD'] === 'GET') echo base64_decode('${Buffer.from(frame.body).toString("base64")}');`,
].join("\n");
writeFileSync(join(target,"index.php"),response,{flag:"wx",mode:0o644});
process.stdout.write("Renderer build "+frame.build+"\n");
