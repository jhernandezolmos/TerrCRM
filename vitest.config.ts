import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(`./${p}/src/index.ts`, import.meta.url));

// Workspace packages resolve to their TypeScript sources in tests (no build step needed).
const alias = {
  "@terr/auth": src("packages/auth"),
  "@terr/core/calls": fileURLToPath(new URL("./packages/core/src/calls.ts", import.meta.url)),
  "@terr/core": src("packages/core"),
  "@terr/db": src("packages/db"),
  "@terr/domain": src("packages/domain"),
  "@terr/llm": src("packages/llm"),
  "@terr/mcp": src("packages/mcp"),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: ["{packages,apps}/*/test/**/*.test.ts", "infra/test/**/*.test.ts"],
          exclude: ["**/*.int.test.ts", "**/node_modules/**"],
        },
      },
      {
        // Real-Postgres tests (RLS, migrations). Needs TERR_TEST_DATABASE_URL; fails loudly without it.
        resolve: { alias },
        test: {
          name: "rls",
          environment: "node",
          include: ["{packages,apps}/*/test/**/*.int.test.ts"],
          fileParallelism: false,
          // Each suite creates a database and applies every migration before testing.
          hookTimeout: 45_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
