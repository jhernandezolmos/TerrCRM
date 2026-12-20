import { describe, expect, it } from "vitest";
import { catalog, templateDraft, uniqueDraft } from "../src/pages/studio/catalog.js";
import { designDraft, readLayout, starters, withoutLayout, type Layout } from "../src/pages/studio/design.js";
import { blank, htmlFile, importText } from "../src/pages/studio/templates.js";

describe("Page studio templates",()=>{
  it("round-trips the editable templates through download and import",()=>{
    for(const draft of Object.values(starters)){
      const imported=importText(htmlFile(draft),"demo.html",blank("page"));
      expect(readLayout(draft)).not.toBeNull();
      expect(readLayout(imported)).toEqual(readLayout(draft));
      expect(readLayout({...draft,html:withoutLayout(draft.html)})).toBeNull();
    }
  });
  it("keeps plain text out of markup and refuses to replace hand-edited source or extra grants",()=>{
    const text='Look --> <strong>today</strong> & "confirm".';
    const draft=designDraft(blank("page"),{style:"paper",blocks:[{kind:"text",text}]});
    expect(draft.html).not.toContain("<strong>");
    expect(draft.html).toContain("&lt;strong&gt;");
    expect(readLayout(draft)?.blocks).toEqual([{kind:"text",text}]);
    expect(readLayout({...draft,html:draft.html.replace("today","tomorrow")})).toBeNull();
    expect(readLayout({...draft,manifest:{...draft.manifest,writes:["task.create"]}})).toBeNull();
    expect(readLayout({...draft,html:"<p>Handmade</p>"})).toBeNull();
    expect(readLayout({...draft,html:"<!--terr-layout-v1 not json-->"})).toBeNull();
  });
  it("asks for the minimum reads and removes grants after a block is removed",()=>{
    const layout:Layout={style:"ink",blocks:[
      {kind:"table",label:"Team",fields:["name","industry"],object:"account",limit:12},
      {kind:"count",label:"Visible accounts",fields:[],object:"account",limit:12},
      {kind:"count",label:"Projects",fields:[],object:"project",limit:12},
    ]};
    const draft=designDraft(blank("page"),layout);
    expect(draft.manifest.reads).toEqual(["account.list","record.list"]);
    expect(designDraft(draft,{...layout,blocks:layout.blocks.slice(2)}).manifest.reads).toEqual(["record.list"]);
    expect(readLayout({...draft,manifest:{...draft.manifest,reads:[]}})).toBeNull();
  });
  it("starts a separate draft even when reusing the same address",()=>{
    const repeated=templateDraft("sales",["sales-overview","sales-overview-2"]);
    expect(repeated?.slug).toBe("sales-overview-3");
    expect(catalog.sales?.slug).toBe("sales-overview");
    expect(templateDraft("constructor",[])).toBeUndefined();
    const slug="a".repeat(80);
    expect(uniqueDraft({...starters.agenda,slug},[slug]).slug).toBe("a".repeat(78)+"-2");
  });
});
