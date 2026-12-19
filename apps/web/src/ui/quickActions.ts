import { allowedAction } from "../pages/record-data.js";

/** Home and search link to the same forms. Only submitting a form runs a write. */
export function quickActions(permissions: readonly string[]) {
  const actions = ["account", "contact", "deal"]
    .filter(object => allowedAction(permissions, object, "create"))
    .map(object => ({ to: "/" + object + "s/new", label: "New " + object, create: true }));
  if (allowedAction(permissions, "deal", "read")) {
    actions.push({ to: "/deals?board=default", label: "Pipeline", create: false });
  }
  return actions;
}
