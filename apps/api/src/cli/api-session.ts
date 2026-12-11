/**
 * A person's session against a RUNNING api, for operator CLIs that stand in for web pages until milestone D. Talks to
 * the same /auth and /api/commands routes as the UI (one command layer, AGENTS.md rule 3), sending the Origin the
 * api expects (TERR_PUBLIC_URL) and keeping the session cookie in memory only.
 */
import type { Config } from "../config.js";

export interface ApiResponse {
  status: number;
  json: Record<string, unknown>;
}

export interface ApiSession {
  post(path: string, body: unknown): Promise<ApiResponse>;
  /** A command as this person; the command's own outcome (`executed`, `proposed`, ...) is in the body. */
  command(name: string, input: unknown): Promise<ApiResponse>;
}

export function createApiSession(config: Config, apiFlag: string | undefined): ApiSession {
  const api = (apiFlag ?? `http://127.0.0.1:${config.TERR_PORT}`).replace(/\/$/, "");
  const origin = new URL(config.TERR_PUBLIC_URL).origin;
  const cookieName = config.TERR_PUBLIC_URL.startsWith("https://") ? "__Host-terr_session" : "terr_session";
  let session: string | undefined;

  const post = async (path: string, body: unknown): Promise<ApiResponse> => {
    const res = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(session ? { cookie: `${cookieName}=${session}` } : {}) },
      body: JSON.stringify(body),
    });
    const m = new RegExp(`${cookieName}=([^;]*)`).exec(res.headers.get("set-cookie") ?? "");
    if (m?.[1] !== undefined) session = m[1];
    const text = await res.text();
    try {
      return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    } catch {
      return { status: res.status, json: { error: "not_json" } };
    }
  };
  return { post, command: (name, input) => post(`/api/commands/${name}`, input) };
}

export const ok = (r: ApiResponse): boolean => r.status >= 200 && r.status < 300;
