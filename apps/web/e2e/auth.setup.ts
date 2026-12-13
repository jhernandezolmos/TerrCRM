import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { test as setup } from "@playwright/test";
import { signInViaApi, state, storageFor } from "./helpers.js";

// One sign-in per person per run: an authenticator code works once (replay protection), so tests share the session.
for (const who of ["owner", "rep"] as const) {
  setup(`sign in as ${who}`, async ({ request }) => {
    await signInViaApi(request, state()[who]);
    mkdirSync(dirname(storageFor(who)), { recursive: true });
    await request.storageState({ path: storageFor(who) });
  });
}
