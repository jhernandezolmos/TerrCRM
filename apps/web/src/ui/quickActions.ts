import { allowedAction } from "../pages/record-data.js";

export function canViewPipeline(permissions: readonly string[]) {
  return allowedAction(permissions, "deal", "read") && allowedAction(permissions, "pipeline", "read");
}

/** Home and search link to the same forms. Only submitting a form runs a write. */
export function quickActions(permissions: readonly string[]) {
  const actions = ["account", "contact", "deal"]
    .filter(object => allowedAction(permissions, object, "create"))
    .map(object => ({ to: "/" + object + "s/new", label: "New " + object, create: true }));
  if (canViewPipeline(permissions)) {
    actions.push({ to: "/deals?board=default", label: "Pipeline", create: false });
  }
  return actions;
}
