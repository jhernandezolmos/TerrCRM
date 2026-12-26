import { buildUrl } from "../src/pages/connections.js";
import { buildCatalogue } from "@terr/mcp";
import { describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";
import { inspect, manifest } from "../src/pages/manifest.js";

const page = manifest.parse({ kind: "page" });
describe("outside requests (D50)", () => {
  it("never leave the host or the path of their connection", () => {
    const url = (base: string, path: string, v = "a") => new URL(buildUrl(base, { name: "x", path, values: { v: "text" } }, path.includes("{v}") ? { v } : {}));
    for (const path of ["//evil.example/x", "/:80/x", "/{v}"]) for (const v of ["//evil.example", "@evil.example", "\\\\evil.example", "?a#b", "x/../../y"]) {
      const to = url("https://erp.example.com", path, v);
      expect(to.host).toBe("erp.example.com");
      expect([to.hash, to.search]).toEqual(["", ""]);
    }
    expect(url("https://erp.example.com/v1", "/a/{v}?q={v}", "x&y=1/ö").href).toBe("https://erp.example.com/v1/a/x%26y%3D1%2F%C3%B6?q=x%26y%3D1%2F%C3%B6");
    for (const path of ["/../x", "/%2e%2e/x", "/a/../../v10"]) expect(() => url("https://erp.example.com/v1", path), path).toThrow(/leaves/);
    expect(() => url("https://erp.example.com/v1", "/{v}/x", "..")).toThrow();
  });
});
describe("Pages input boundary", () => {
  it.each([
    "<base href='/'>",
    "<iframe></iframe>",
    "<object></object>",
    "<embed>",
    "<div onclick='noop()'>x</div>",
    "<a href='https://invalid.example'>outside</a>",
    "<img src='//invalid.example/a'>",
    "<img src='data:image/svg+xml;base64,QQ=='>",
    "<script src='/example'></script>",
    "<form action='/me'>post</form>",
    "<button formaction='/'>post</button>",
    "<link rel='dns-prefetch' href='//invalid.example'>",
    "<style>@import 'theme.css'</style>",
    "<style>p{background:url(//invalid.example)}</style>",
    "<style>p{background:im/**/age-set('https://invalid.example')}</style>",
    "<div style='background:u\\72l(abc)'></div>",
    "<meta http-equiv='refresh' content='0;url=/'><p>x</p>",
    "<script>while(</script>",
    "<p title='broken>",
    "<div data-terr-object='account' data-terr-fields='name'></div>",
  ])("rejects unsafe or invalid markup (%#)", (input) => {
    expect(() => inspect(input, "page", page)).toThrow();
  });
  it("limits the decoded size in bytes for each kind and rejects incompatible capabilities", () => {
    for (const kind of ["page", "widget", "action"] as const) {
      const m = manifest.parse({
        kind,
        slots: kind === "widget" ? ["home"] : kind === "action" ? ["list.toolbar"] : [],
        objects: kind === "action" ? ["account"] : [],
      });
      expect(() => inspect("ü".repeat(kind === "page" ? 262145 : 32769), kind, m)).toThrow(/KiB/);
      expect(() => inspect("<p>ok</p>", kind, m)).not.toThrow();
      expect(() => inspect("ok", kind, { ...m, reads: ["page.get"] })).toThrow();
      expect(() => inspect("ok", kind, { ...m, writes: ["deal.delete"] })).toThrow();
      expect(() => inspect("ok", kind, { ...m, storage: { ...m.storage, record: true } })).toThrow();
    }
    expect(() => inspect("ok", "page", { ...page, slots: ["record.sidebar"] })).toThrow();
    expect(() => inspect("ok", "widget", page)).toThrow();
  });
  it("returns a data tree with no executable browser elements and warns about embedded data", () => {
    const checked = inspect(
      "<h1>name@example.org</h1><script>await terr.context()</script><style>body{color: red}</style>",
      "page",
      page,
    );
    expect(checked.tree.scripts).toEqual([{ code: "await terr.context()", module: false, name: "script-1.js", lazy: false }]);
    expect(checked.tree.children).toEqual([{ tag: "h1", attrs: {}, children: ["name@example.org"] }]);
    expect(checked.warnings).toHaveLength(1);
  });
  it("accepts modules that import built-in libraries or files of the same item, and nothing else", () => {
    const check = (html: string) => () => inspect(html, "app", { ...page, kind: "app" });
    const card = '<script type="module" data-module="ui/card.js">export default 1</script>';
    expect(check(`${card}<script type="module">import a from "./ui/card"; import {html} from "htm/preact";</script>`)).not.toThrow();
    expect(check(`${card}<script type="module" data-entry="ui/main.js">import a from "./card.js"; export * from "react";</script>`)).not.toThrow();
    for (const bad of ["lodash", "https://invalid.example/x.js", "./missing.js", "data:text/javascript,1", "//invalid.example/x.js"])
      expect(check(`<script type="module">import x from "${bad}";</script>`), bad).toThrow(/unavailable/);
    expect(check(card + card)).toThrow(/own name/);
    expect(check('<script type="module" src="./x.js"></script>')).toThrow();
    expect(() => inspect('<svg viewBox="0 0 9 9" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h9" fill="url(#a)"/></svg>', "page", page)).not.toThrow();
    for (const bad of ['<svg><image href="//invalid.example/a"/></svg>', '<svg><path fill="url(//invalid.example/a)"/></svg>', "<svg><foreignObject></foreignObject></svg>", "<svg onload='x()'></svg>"])
      expect(() => inspect(bad, "page", page), bad).toThrow();
  });
  it("exposes exactly six beta tools for write-propose, never publishing, storage or placements", () => {
    const registry = domainRegistry();
    const catalogue = (profile: "read" | "write-propose", betaTools: boolean) =>
      buildCatalogue(registry, profile, { enabled: true, betaTools })
        .map((x) => x.command)
        .filter((n) => n.startsWith("page."))
        .sort();
    expect(catalogue("read", true)).toEqual([]);
    expect(catalogue("write-propose", false)).toEqual([]);
    expect(catalogue("write-propose", true)).toEqual([
      "page.create_draft",
      "page.describe_kit",
      "page.get",
      "page.list",
      "page.update_draft",
      "page.validate",
    ]);
  });
});
