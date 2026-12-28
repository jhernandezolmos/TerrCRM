/** Libraries that page code can import. They run inside the interpreter too. */
import preact from "../../node_modules/preact/dist/preact.mjs?raw";
import hooks from "../../node_modules/preact/hooks/dist/hooks.mjs?raw";
import compat from "../../node_modules/preact/compat/dist/compat.mjs?raw";
import jsx from "../../node_modules/preact/jsx-runtime/dist/jsxRuntime.mjs?raw";
import htm from "../../node_modules/htm/dist/htm.module.js?raw";

const react='export * from "preact/compat"; export { default } from "preact/compat";';
const runtime='export * from "preact/jsx-runtime";';
export const builtIn:Record<string,string>={
  terr:"export default globalThis.terr;",
  preact,"preact/hooks":hooks,"preact/compat":compat,"preact/jsx-runtime":jsx,htm,
  "htm/preact":'import { h, render, Component, Fragment } from "preact"; import htm from "htm"; export * from "preact/hooks"; export { h, render, Component, Fragment }; export const html = htm.bind(h);',
  react,"react-dom":react,"react/jsx-runtime":runtime,
  "react-dom/client":'import { render } from "preact"; export function createRoot(box) { return { render: view => render(view, box), unmount: () => render(null, box) }; } export default { createRoot };',
};
