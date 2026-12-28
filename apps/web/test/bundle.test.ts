import { describe, expect, it } from "vitest";
import { bundle } from "../src/pages/studio/bundle.js";
const file=(path:string,text:string)=>({path,text:async()=>text,bytes:async()=>new TextEncoder().encode(text)});
describe("app folder upload",()=>{
  it("puts a built app into one document",async()=>{
    const {html,name}=await bundle([
      file("dist/index.html",'<head><link rel="icon" href="/x.ico"><link rel="stylesheet" href="/assets/a.css"><script type="module" crossorigin src="/assets/main-1.js"></script></head><body><img alt="Logo" src="./logo.png"></body>'),
      file("dist/assets/a.css","p{color:red}"),file("dist/assets/main-1.js",'import x from "./part.js"; const s="</script>$&";\n//# sourceMappingURL=main.js.map'),
      file("dist/assets/part.js","export default 1"),file("dist/logo.png","PNG"),
    ]);
    expect(name).toBe("index.html");
    expect(html).toContain("<style>\np{color:red}\n</style>");
    expect(html).toContain('<script type="module" data-entry="assets/main-1.js">');
    expect(html).toContain('<\\/script>$&');
    expect(html).toContain('data-module="assets/part.js"');
    expect(html).toContain("data:image/png;base64,UE5H");
    expect(html).not.toMatch(/sourceMappingURL|x\.ico/);
  });
  it("leaves remote files in place, so the server refuses them",async()=>{
    const {html}=await bundle([file("a.html",'<script src="https://invalid.example/x.js"></script>'),file("x.js","1")]);
    expect(html).toContain('src="https://invalid.example/x.js"');
  });
  it("needs one clear start page",async()=>{
    await expect(bundle([file("a.js","1")])).rejects.toThrow("index.html");
    await expect(bundle([file("a.html",""),file("b.html","")])).rejects.toThrow("index.html");
  });
});
