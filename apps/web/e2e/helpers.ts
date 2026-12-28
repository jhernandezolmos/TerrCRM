import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { APIRequestContext } from "@playwright/test";

export interface E2EPerson {
  email: string;
  password: string;
  totpSecret: string;
  name: string;
  role: string;
  userId: string;
}
export interface E2EState {
  origin: string;
  /** The fake AI model on loopback (D48). */
  model: string;
  invite: string;
  tenant: { id: string; name: string };
  owner: E2EPerson;
  rep: E2EPerson;
}

/** Written by apps/api/test/e2e-server.ts when the test server starts. Test values only. */
export const state = (): E2EState => JSON.parse(readFileSync(new URL("./.state.json", import.meta.url), "utf8")) as E2EState;

export const storageFor = (who: "owner" | "rep") => new URL(`./.auth/${who}.json`, import.meta.url).pathname;

function base32Decode(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 code for now (30 s, 6 digits, SHA-1), as an authenticator app shows it. */
export function totpNow(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

/** Signs in through the real /auth routes (password, code, workspace); cookies land in the request's context. */
export async function signInViaApi(request: APIRequestContext, who: E2EPerson, s = state()): Promise<void> {
  const headers = { origin: s.origin };
  const ok = async (path: string, data: object) => {
    const res = await request.post(path, { data, headers });
    if (!res.ok()) throw new Error(`${path} answered ${res.status()}`);
  };
  await ok("/auth/login", { email: who.email, password: who.password });
  await ok("/auth/mfa", { code: totpNow(who.totpSecret) });
  await ok("/auth/tenant", { tenantId: s.tenant.id });
}

/** Use the browser client's request budget for fixtures and respect the server's pre-execution refusal. */
export async function postCommand(request:APIRequestContext,name:string,data:object){
  const post=()=>request.post("/api/commands/"+name,{headers:{origin:state().origin},data});
  const response=await post();
  const delay=Number(response.headers()["retry-after"]);
  if(response.status()!==429||!(delay>0&&delay<=3)||(await response.json()).error!=="rate_limited")return response;
  await new Promise(resolve=>setTimeout(resolve,delay*1000));
  return post();
}
