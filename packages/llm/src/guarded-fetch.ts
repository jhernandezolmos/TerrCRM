import { guardedLookup, isPublicAddress } from "@terr/core";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const MAX_BYTES = 1024 * 1024;
/**
 * `fetch` for an endpoint a workspace chose (D48). Public https only, unless the operator listed the origin. The address
 * is checked inside the socket's lookup, redirects are not followed and the answer is capped. Supports what
 * OpenAICompatibleProvider sends: a POST with a string body.
 */
export function guardedFetch(privateOrigins: readonly string[]): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const allowPrivate = privateOrigins.includes(url.origin);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivate && (url.protocol !== "https:" || (isIP(host) && !isPublicAddress(host)))) return Promise.reject(new Error("blocked address"));
    const body = String(init?.body ?? "");
    return new Promise<Response>((resolve, reject) => {
      const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
        url,
        {
          method: init?.method ?? "GET",
          headers: { ...Object.fromEntries(new Headers(init?.headers)), "content-length": String(Buffer.byteLength(body)), "user-agent": "Terr/1" },
          lookup: guardedLookup(allowPrivate),
          ...(init?.signal ? { signal: init.signal } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BYTES) req.destroy(new Error("answer too large"));
            else chunks.push(c);
          });
          res.on("error", reject);
          res.on("end", () => {
            const status = res.statusCode ?? 502;
            const retry = res.headers["retry-after"];
            // 204 and 3xx have no usable answer here; Response also refuses a body on some of them.
            resolve(new Response(status === 200 ? Buffer.concat(chunks) : null, { status, ...(retry ? { headers: { "retry-after": retry } } : {}) }));
          });
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  };
}
