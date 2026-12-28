/**
 * The web app's only way to the server (D1): the existing `/auth/*` routes, `/me` and `POST /api/commands/<name>`
 * (D24). Same origin, session cookie, JSON. Every write is a command (rule 3); the server decides what is allowed and
 * the UI shows its answer, never its own guess.
 */

/** What went wrong, in words a screen can act on. */
export type ApiErrorKind =
  | "unauthenticated" // signed out or session ended: sign in again
  | "forbidden" // signed in, not allowed
  | "validation" // the input was refused; `details` says which fields
  | "not_found" // no such record (or not visible to you)
  | "conflict" // someone changed it first, or a duplicate
  | "rate_limited" // too many calls; `retryAfterSeconds`
  | "unavailable" // the server or a dependency is down
  | "network" // no answer at all
  | "server"; // unexpected failure on the server

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  /** The server's error code (`validation_failed`, `conflict`, ...). */
  readonly code: string | undefined;
  readonly details: unknown;
  readonly retryAfterSeconds: number | undefined;

  constructor(kind: ApiErrorKind, status: number, code?: string, message?: string, details?: unknown, retryAfterSeconds?: number) {
    super(message ?? code ?? kind);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function kindFor(status: number): ApiErrorKind {
  if (status === 400 || status === 413 || status === 415) return "validation";
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status === 502 || status === 503 || status === 504) return "unavailable";
  return "server";
}

// One document owns one authenticated CRM context. A switch opens a fresh
// document, so cached records and draft forms cannot follow the user.
let documentContext: string | undefined;

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(documentContext && /^\/api\/(commands|ai)\//.test(path) ? { "x-terr-context": documentContext } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError("network", 0);
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // Not JSON (a proxy's error page, say): the status alone decides.
  }
  if (!res.ok) {
    const e = (json ?? {}) as { error?: string; message?: string; details?: unknown };
    if (e.error === "context_changed" || (documentContext && res.status === 401)) {
      window.location.replace("/");
    }
    const retry = Number(res.headers.get("retry-after"));
    // A refused Origin is a deployment problem, not the person's: say so as a server failure.
    const kind = e.error === "bad_origin" ? "server" : kindFor(res.status);
    throw new ApiError(kind, res.status, e.error, e.message, e.details, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }
  return { status: res.status, body: json as T };
}

/** A command's answer: done now, or waiting for a person to approve (D39: agents and some connections propose). */
export type CommandResult<T> = { status: "executed"; result: T } | { status: "pending_approval"; proposalId: string };

export async function command<T>(name: string, input: object = {}): Promise<CommandResult<T>> {
  const path = `/api/commands/${encodeURIComponent(name)}`;
  try {
    return (await request<CommandResult<T>>("POST",path,input)).body;
  } catch (error) {
    // Terr emits this response before opening a command transaction. Never replay an ambiguous write failure.
    if (!(error instanceof ApiError) || error.kind!=="rate_limited" || error.code!=="rate_limited" ||
        !error.retryAfterSeconds || error.retryAfterSeconds>3) throw error;
    await new Promise(resolve=>setTimeout(resolve,error.retryAfterSeconds!*1000));
    return (await request<CommandResult<T>>("POST",path,input)).body;
  }
}

/** For reads: the result, or an error if the server unexpectedly asked for approval. */
export async function read<T>(name: string, input: object = {}): Promise<T> {
  const out = await command<T>(name, input);
  if (out.status !== "executed") throw new ApiError("server", 202, "pending_approval", "A read was sent for approval");
  return out.result;
}

/** The writing assistant (D48). Never retried: a second call costs tokens again. */
export async function postAi<T>(path: "/api/ai/test" | "/api/ai/draft", body: object = {}): Promise<T> {
  return (await request<T>("POST", path, body)).body;
}
/** The AI routes explain a refused key, a used-up limit or a busy model themselves. */
export function describeAiError(e: unknown): string {
  return e instanceof ApiError && e.code && e.message !== e.code && ["model_unavailable", "budget_exhausted", "rate_limited", "forbidden", "not_found", "validation_failed"].includes(e.code)
    ? e.message : describeError(e);
}

/** Outside data for an app (D50). Terr's server makes the call. */
export async function postExternal(path:"/api/apps/external"|"/api/apps/connection-test",body:object):Promise<unknown>{
  return (await request<{data:unknown}>("POST",path,body)).body.data;
}

export async function pageFrameConfig():Promise<{origin:string|null;build:string|null}> {
  return (await request<{origin:string|null;build:string|null}>("GET","/api/pages/frame-config")).body;
}

export type SessionStage = "mfa" | "enroll" | "full";
export interface Session {
  userId: string;
  stage: SessionStage;
  workspaces: { id: string; name: string }[];
  activeTenantId: string | null;
}
export interface Me {
  userId: string;
  displayName: string | null;
  email: string | null;
  tenantId: string;
  tenantName: string | null;
  role: string;
  teamIds: string[];
  permissions: string[];
}

function checkContext(userId: string, tenantId: string | null) {
  const next = `${userId}:${tenantId}`;
  if (documentContext && next !== documentContext) {
    window.location.replace("/");
    throw new ApiError("conflict", 409, "context_changed");
  }
  return next;
}

export async function getSession(): Promise<Session> {
  const { body } = await request<Session>("GET", "/auth/session");
  checkContext(body.userId, body.activeTenantId);
  return body;
}

export async function getMe(): Promise<Me> {
  const { body } = await request<Me>("GET", "/me");
  documentContext = checkContext(body.userId, body.tenantId);
  return body;
}

// Only an invalidation signal crosses tabs. Never pass session or CRM data.
const changes = typeof window !== "undefined" && "BroadcastChannel" in window
  ? new BroadcastChannel("terr-session") : null;
changes?.addEventListener("message", () => window.location.replace("/"));
if (typeof window !== "undefined") {
  window.addEventListener("pageshow", e => {
    if (e.persisted) window.location.reload();
  });
}

export async function authPost<T = unknown>(path: `/auth/${string}`, body: object = {}): Promise<T> {
  const result = await request<T>("POST", path, body);
  if (path === "/auth/login" || path === "/auth/tenant" || path === "/auth/logout") changes?.postMessage("changed");
  return result.body;
}

/** One sentence for a person, per kind; screens add the next step. */
export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong in the app. Reload the page and try again.";
  switch (e.kind) {
    case "unauthenticated":
      return "Your session has ended. Sign in again.";
    case "forbidden":
      return "You don't have access to this. Ask a workspace admin if you need it.";
    case "validation":
      return e.message && e.message !== e.code ? e.message : "Some values were not accepted. Check them and try again.";
    case "not_found":
      return "This doesn't exist, or you can't see it.";
    case "conflict":
      return "Someone changed this first. Reload to see the latest version, then try again.";
    case "rate_limited":
      return `Too many requests. Wait ${e.retryAfterSeconds ?? "a few"} seconds and try again.`;
    case "unavailable":
      return "Terr is unavailable right now. Try again in a minute.";
    case "network":
      return "Can't reach Terr. Check your connection and try again.";
    case "server":
      return "Terr couldn't finish this. Try again; if it keeps happening, tell your admin.";
  }
}
