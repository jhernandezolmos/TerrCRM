import { describe,expect,it } from "vitest";
import { layoutDeck,WIDTH,HEIGHT,type Element } from "../src/pages/presentations/layout.js";
import { merge,starters,type Context,type Deck,type Field } from "../src/pages/presentations/model.js";
import { presentationParts,xml,zip } from "../src/pages/presentations/pptx.js";

const field=(key:string,value:string|null,type="text",unit:string|null=null):Field=>({key,label:null,type,value,unit});
const contact=(n:number)=>[field("first_name","Ana "+n),field("last_name","Example"),field("title","Head of operations"),field("email",`ana${n}@example.test`)];
const data:Context={name:"Court & Co <b>",workspace:"Club",me:"Olivia",today:"Dec 25, 2026",
  fields:[field("name","Court & Co <b>"),field("amount","1234567.50","number","EUR"),field("industry",null),field("description","{{me}}")],
  related:{contacts:{rows:Array.from({length:40},(_,n)=>contact(n)),more:false}}};
const deck=(slides:Deck["slides"]):Deck=>({theme:"violet",footer:"",slides});
const textOf=(elements:Element[])=>elements.flatMap(e=>e.kind==="text"?e.paragraphs.map(p=>p.text):e.kind==="table"?e.rows.flat():[]).join("\n");

describe("presentation placeholders",()=>{
  it("formats values, uses defaults, reports gaps and never expands braces from CRM data",()=>{
    const missing=new Set<string>();
    expect(merge('{{amount}} {{industry | default: "none"}} {{description}} {{ industry }}{{constructor}}',data,missing)).toBe("1,234,567.50 EUR none {{me}} ");
    expect([...missing]).toEqual(["industry","constructor"]);
  });
});
describe("presentation layout",()=>{
  it("keeps every element of every starter on the slide",()=>{
    for(const object of ["account","deal","contact","project"])for(const starter of starters(object)){
      const {pages}=layoutDeck(starter.deck,data);
      expect(pages.length).toBeGreaterThanOrEqual(starter.deck.slides.length);
      for(const e of pages.flatMap(p=>p.elements)){
        expect(e.x).toBeGreaterThanOrEqual(0);expect(e.y).toBeGreaterThanOrEqual(0);
        expect(e.x+e.w).toBeLessThanOrEqual(WIDTH);expect(e.y+e.h).toBeLessThanOrEqual(HEIGHT);
      }
    }
  });
  it("continues long text and tables without losing words or rows",()=>{
    const words=Array.from({length:1200},(_,i)=>"word"+i);
    const text=layoutDeck(deck([{kind:"text",title:"Long",body:words.join(" ")}]),data);
    expect(text.pages.length).toBeGreaterThan(1);
    const all=text.pages.map(p=>textOf(p.elements)).join("\n");
    expect(words.filter(w=>!new RegExp("\\b"+w+"\\b").test(all))).toEqual([]);
    const table=layoutDeck(deck([{kind:"table",title:"People",source:"contacts",columns:["first_name","email"]}]),data);
    expect(table.pages.length).toBeGreaterThan(1);
    const cells=table.pages.map(p=>textOf(p.elements)).join("\n");
    for(let n=0;n<40;n++)expect(cells).toContain(`ana${n}@example.test`);
  });
  it("keeps a long address intact and inside its card",()=>{
    const url="https://www.northwind-sports.example/about-us/locations/all";
    const {pages}=layoutDeck(deck([{kind:"text",title:"Link",body:url.repeat(3)}]),data);
    expect(textOf(pages[0]!.elements)).toContain(url.repeat(3));
    const card=layoutDeck(deck([{kind:"facts",title:"Facts",fields:["website","name","amount","description","industry"]}]),{...data,fields:[...data.fields,field("website",url)]});
    const value=card.pages[0]!.elements.find(e=>e.kind==="text"&&e.paragraphs[0]!.text===url);
    expect(value?.kind==="text"&&value.size).toBeLessThanOrEqual(16);
  });
  it("says when a value was shortened or a related list is unavailable",()=>{
    const long={...data,fields:[field("description","very long value ".repeat(200))]};
    expect(layoutDeck(deck([{kind:"facts",title:"Facts",fields:["description"]}]),long).shortened).toEqual([0]);
    const {pages}=layoutDeck(deck([{kind:"table",title:"Deals",source:"deals",columns:["name"]}]),data);
    expect(textOf(pages[0]!.elements)).toContain("can’t export deals");
  });
});
describe("pptx file",()=>{
  it("escapes CRM text and removes characters XML forbids",()=>{
    expect(xml('a\u0000\ud800<&">é😀')).toBe("a&lt;&amp;&quot;&gt;é😀");
    const {pages}=layoutDeck(starters("account")[0]!.deck,data);
    const parts=presentationParts(pages,"violet",data.name,new Date(0));
    expect(parts.get("ppt/slides/slide1.xml")).toContain("Court &amp; Co &lt;b&gt;");
    expect([...parts.keys()].filter(k=>/slides\/slide\d+\.xml$/.test(k))).toHaveLength(pages.length);
    expect([...parts.values()].join("")).not.toContain("TargetMode");
  });
  it("writes a ZIP with a correct checksum and directory",()=>{
    const bytes=zip(new Map([["a.txt","123456789"]])),view=new DataView(bytes.buffer);
    expect(view.getUint32(14,true)).toBe(0xcbf43926);
    const end=bytes.length-22;
    expect(view.getUint32(end,true)).toBe(0x06054b50);
    expect(view.getUint32(view.getUint32(end+16,true),true)).toBe(0x02014b50);
  });
});
