import { QueryCache, QueryClient, MutationCache, useQuery } from "@tanstack/react-query";
import { ApiError, getMe, getSession, type Me, type Session } from "./api.js";

export const sessionKey = ["session"] as const;
export const meKey = ["me"] as const;

/** Where the person stands: signed out, part-way through sign-in, without a workspace, or in. */
export type Access =
  | { state: "loading" }
  | { state: "signed_out" }
  | { state: "needs_code"; session: Session } // password done, authenticator code next
  | { state: "needs_enrollment"; session: Session } // no authenticator yet
  | { state: "needs_workspace"; session: Session }
  | { state: "ready"; session: Session; me: Me }
  | { state: "error"; error: unknown };

const isSignedOut = (e: unknown) => e instanceof ApiError && e.kind === "unauthenticated";

export function makeQueryClient(): QueryClient {
  // A session that ends while someone works (expiry, sign-out elsewhere, removed membership) sends them to sign-in.
  const onError = (e: unknown) => {
    if (isSignedOut(e)) void client.invalidateQueries({ queryKey: sessionKey });
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // Queries are reads. Respect Retry-After on transient rate limits. Writes never retry.
        retry: (count, e) => count < 2 && e instanceof ApiError && (e.kind === "network" || e.kind === "unavailable" || e.kind === "rate_limited"),
        retryDelay: (count,e) => e instanceof ApiError && e.kind === "rate_limited"
          ? Math.max(1,e.retryAfterSeconds ?? 1)*1000 : 1000 * 2 ** count,
        refetchOnWindowFocus: true,
      },
      mutations: { retry: false },
    },
  });
  return client;
}

export function useAccess(): Access {
  const session = useQuery({
    queryKey: sessionKey,
    queryFn: async () => {
      try {
        return await getSession();
      } catch (e) {
        if (isSignedOut(e)) return null;
        throw e;
      }
    },
  });
  const ready = session.data?.stage === "full" && Boolean(session.data.activeTenantId);
  const me = useQuery({
    queryKey: [...meKey, session.data?.userId, session.data?.activeTenantId],
    queryFn: getMe,
    enabled: ready,
  });

  if (session.isPending) return { state: "loading" };
  if (session.isError) return { state: "error", error: session.error };
  const s = session.data;
  if (!s) return { state: "signed_out" };
  if (s.stage === "mfa") return { state: "needs_code", session: s };
  if (s.stage === "enroll") return { state: "needs_enrollment", session: s };
  if (!s.activeTenantId) return { state: "needs_workspace", session: s };
  if (me.isPending) return { state: "loading" };
  if (me.isError) return isSignedOut(me.error) ? { state: "signed_out" } : { state: "error", error: me.error };
  return { state: "ready", session: s, me: me.data };
}
