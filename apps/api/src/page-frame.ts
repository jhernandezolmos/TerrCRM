import { createHash } from "node:crypto";

/** The renderer is static and contains only trusted code. No CRM cookies or
 * credentials are needed. Both the test host and the deployment script use this
 * exact response. The parent compares the build id before transferring data. */
export function frameOrigin(input:string) {
  const url = new URL(input);
  const local = ["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  if (!(url.protocol==="https:" || (local && url.protocol==="http:")) || input.replace(/\/$/,"") !== url.origin) {
    throw new Error("Pages requires an HTTPS origin without a path. Loopback HTTP is permitted for development.");
  }
  return url.origin;
}
export function generateFrame(script:string,parent:string) {
  if (!script.trim() || /<\/script|\0|\r/i.test(script)) throw new Error("Invalid renderer bundle");
  const origin=frameOrigin(parent);
  const hash=createHash("sha256").update(script,"utf8").digest();
  const build=hash.toString("hex");
  const csp=[
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src 'sha256-${hash.toString("base64")}' 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'none'",
    "font-src 'none'",
    "worker-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
  ].join("; ");
  const headers={
    "Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":csp,
    "X-Content-Type-Options":"nosniff",
    "X-DNS-Prefetch-Control":"off",
    "X-Robots-Tag":"noindex, nofollow",
    "Referrer-Policy":"no-referrer",
    "Permissions-Policy":"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cache-Control":"no-store",
  };
  const body=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="terr-build" content="${build}"><title>Terr Pages</title></head><body><script>${script}</script></body></html>`;
  return {headers,body,build};
}
