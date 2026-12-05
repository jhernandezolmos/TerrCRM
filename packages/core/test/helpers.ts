import type { ActorContext, Permission } from "../src/index.js";

export function actor(overrides: Partial<ActorContext> = {}, perms: Permission[] = []): ActorContext {
  return {
    tenantId: "00000000-0000-7000-8000-000000000001",
    userId: "00000000-0000-7000-8000-0000000000aa",
    actorType: "user",
    teamIds: [],
    permissions: new Set(perms),
    ...overrides,
  };
}
