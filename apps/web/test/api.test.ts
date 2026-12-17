import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, command, describeError, read } from "../src/api.js";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers }));

afterEach(() => vi.unstubAllGlobals());

describe("command client", () => {
  it("posts the input as JSON to the command route, same origin", async () => {
    const f = reply(200, { status: "executed", result: { id: "a1" } });
    vi.stubGlobal("fetch", f);
    expect(await read("account.get", { id: "a1" })).toEqual({ id: "a1" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/commands/account.get");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", body: '{"id":"a1"}' });
  });

  it("passes a pending approval through for writes", async () => {
    vi.stubGlobal("fetch", reply(202, { status: "pending_approval", proposalId: "p1" }));
    expect(await command("account.update", {})).toEqual({ status: "pending_approval", proposalId: "p1" });
  });

  it("turns refusals into kinds a screen can act on", async () => {
    const cases: [number, unknown, string][] = [
      [400, { error: "validation_failed", message: "name is required" }, "validation"],
      [401, { error: "unauthenticated" }, "unauthenticated"],
      [403, { error: "forbidden" }, "forbidden"],
      [403, { error: "bad_origin" }, "server"],
      [404, { error: "not_found" }, "not_found"],
      [409, { error: "conflict", details: { possible_duplicates: [] } }, "conflict"],
      [503, { error: "budget_exhausted" }, "unavailable"],
      [500, undefined, "server"],
    ];
    for (const [status, body, kind] of cases) {
      vi.stubGlobal("fetch", reply(status, body));
      const e = await read("x.y").catch((err: unknown) => err);
      expect(e, String(status)).toBeInstanceOf(ApiError);
      expect((e as ApiError).kind, `${status} ${JSON.stringify(body)}`).toBe(kind);
    }
  });

  it("reads Retry-After and explains it", async () => {
    vi.stubGlobal("fetch", reply(429, { error: "rate_limited" }, { "retry-after": "7" }));
    const e = (await read("x.y").catch((err: unknown) => err)) as ApiError;
    expect(e.retryAfterSeconds).toBe(7);
    expect(describeError(e)).toBe("Too many requests. Wait 7 seconds and try again.");
  });

  it("reports no answer at all as a network problem", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const e = (await read("x.y").catch((err: unknown) => err)) as ApiError;
    expect(e.kind).toBe("network");
    expect(describeError(e)).toContain("Check your connection");
  });
});

it("retries one explicit, short pre-execution limit but never replays an uncertain write",async()=>{
  const f=reply(200,{status:"executed",result:{id:"a"}}).mockResolvedValueOnce(
    new Response(JSON.stringify({error:"rate_limited"}),{status:429,headers:{"retry-after":"0.001"}}));
  vi.stubGlobal("fetch",f);
  await expect(command("account.update",{id:"a"})).resolves.toMatchObject({status:"executed"});
  expect(f).toHaveBeenCalledTimes(2);
  const uncertain=reply(503,{error:"unavailable"},{"retry-after":"1"});
  vi.stubGlobal("fetch",uncertain);
  await expect(command("account.update",{})).rejects.toMatchObject({kind:"unavailable"});
  expect(uncertain).toHaveBeenCalledTimes(1);
});
