/** What a Page or app may put on screen. The API checks uploads with this list and the renderer checks every change a
 * script makes with the same one, so text from a record can never become a script, a handler or a request. No imports. */
const words = (s: string) => new Set(s.trim().split(/\s+/));
export const htmlTags = words(`main header footer nav div span p h1 h2 h3 h4 h5 h6 section article aside address blockquote pre code kbd var
  samp strong b u i s em mark small sub sup time cite abbr q br hr wbr ul ol li dl dt dd figure figcaption table caption thead tbody tfoot tr
  td th colgroup col a img details summary button label input textarea select optgroup option fieldset legend output form meter progress bdi bdo
  del ins hgroup search menu`);
export const svgTags = words(`svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath
  mask pattern marker title desc symbol`);
const attributes = words(`id class title role lang dir style hidden tabindex type placeholder value checked disabled readonly required min max
  step minlength maxlength rows cols multiple selected for scope colspan rowspan span align width height alt open datetime start reversed label
  size low high optimum pattern inputmode draggable spellcheck enterkeyhint list translate`);
const svgAttributes = words(`d x y x1 y1 x2 y2 cx cy r rx ry dx dy points viewBox preserveAspectRatio transform fill fill-opacity fill-rule stroke
  stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit opacity offset stop-color
  stop-opacity gradientUnits gradientTransform spreadMethod fx fy text-anchor dominant-baseline alignment-baseline font-size font-weight
  font-family letter-spacing clip-path clip-rule clipPathUnits mask maskUnits patternUnits patternTransform marker-start marker-mid marker-end
  markerWidth markerHeight refX refY orient vector-effect pathLength rotate textLength lengthAdjust paint-order shape-rendering`);
const controls = words("input select textarea button");
const inputTypes = /^(text|search|number|checkbox|radio|date|datetime-local|month|week|time|range|color|email|tel|url|button|submit|reset)$/i;

/** No escaping, network-capable functions or at-rules that can import resources. CSP also blocks all requests. */
export const safeCss = (css: string) =>
  !/\\|@import|@namespace|url\s*\(|(?:image|image-set|cross-fade|paint|element|src)\s*\(|behavior\s*:|-moz-binding/i.test(
    css.replace(/\/\*[\s\S]*?\*\//g, ""),
  );
/** "skip" is harmless and left out. "refuse" is an error in an upload and a dropped change at run time. */
export function checkAttribute(tag: string, name: string, value: string): "keep" | "skip" | "refuse" {
  const svg = svgTags.has(tag) && !htmlTags.has(tag);
  if (name === "style") return safeCss(value) ? "keep" : "refuse";
  if (name === "type" && tag === "input") return inputTypes.test(value) ? "keep" : "refuse";
  if (name === "src") return tag === "img" && /^data:image\/(?:jpeg|png|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value) ? "keep" : "refuse";
  if (name === "href") return tag === "a" && /^#[\w-]*$/.test(value) ? "skip" : "refuse";
  // A name on a form or image would shadow properties of the renderer's own document.
  if (name === "name") return controls.has(tag) ? "keep" : "skip";
  if (name === "autocomplete" || (svg && /^xmlns(:|$)/.test(name))) return "skip";
  if (/^(data|aria)-[\w.-]+$/.test(name) || attributes.has(name)) return "keep";
  if (svg && svgAttributes.has(name)) return !/url\s*\(|\\/i.test(value) || /^\s*url\(\s*#[\w-]+\s*\)\s*$/i.test(value) ? "keep" : "refuse";
  return "refuse";
}
/** Libraries every script can import. React names resolve to Preact's compatible API. */
export const libraries = [
  "terr", "preact", "preact/hooks", "preact/compat", "preact/jsx-runtime", "htm", "htm/preact",
  "react", "react/jsx-runtime", "react-dom", "react-dom/client",
];
/** Resolves an import between the modules of one page. Undefined = not available. */
export function resolveModule(from: string, name: string, own: (path: string) => boolean): string | undefined {
  if (libraries.includes(name)) return name;
  if (!/^\.{0,2}\//.test(name)) return undefined;
  const path = name.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of name.split("/")) {
    if (part === "..") path.pop();
    else if (part && part !== ".") path.push(part);
  }
  const file = path.join("/");
  return [file, `${file}.js`, `${file}.mjs`, `${file}/index.js`].find(own);
}
