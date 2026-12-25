import { describe,expect,it } from "vitest";
import { documentParts } from "../src/pages/presentations/docx.js";
import { layoutDeck,toFree,WIDTH,HEIGHT,type Element } from "../src/pages/presentations/layout.js";
import { merge,prune,starters,totals,visible,type Context,type Deck,type Field } from "../src/pages/presentations/model.js";
import { presentationParts } from "../src/pages/presentations/pptx.js";
import { xml,zip } from "../src/pages/presentations/ooxml.js";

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
const pixel="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const picture={data:"data:image/png;base64,"+pixel,w:200,h:100};
describe("slide layouts",()=>{
  const box=(title:string)=>({title,body:"- {{name}}\n- second"});
  it("places every card style inside the slide and reports text that does not fit",()=>{
    for(const style of ["outline","solid","columns","stats","steps"] as const)for(let n=1;n<=6;n++){
      const {pages,shortened}=layoutDeck(deck([{kind:"cards",title:"Cards",style,items:Array.from({length:n},(_,i)=>box("Box "+i))}]),data);
      expect(pages).toHaveLength(1);
      expect(shortened).toEqual([]);
      for(const e of pages[0]!.elements){expect(e.x+e.w).toBeLessThanOrEqual(WIDTH);expect(e.y+e.h).toBeLessThanOrEqual(HEIGHT);expect(e.h).toBeGreaterThan(0);}
    }
    expect(layoutDeck(deck([{kind:"cards",title:"Cards",style:"outline",items:[{title:"A",body:"word ".repeat(200)},...Array.from({length:5},()=>box("B"))]}]),data).shortened).toEqual([0]);
  });
  it("shows a slide only when its condition holds",()=>{
    const when=(field:string,op:"filled"|"empty"|"eq"|"neq"|"gt"|"lt",value="")=>visible({kind:"text",title:"",body:"",when:{field,op,value}},data);
    expect([when("amount","filled"),when("industry","empty"),when("amount","gt","99999.9"),when("amount","lt","1000"),when("name","eq","court & co <b>"),when("name","neq","x"),when("industry","lt","5")])
      .toEqual([true,true,true,false,true,true,false]);
    const slides:Deck["slides"]=[{kind:"text",title:"One",body:"",when:{field:"industry",op:"filled",value:""}},{kind:"text",title:"Two",body:""}];
    expect(layoutDeck(deck(slides),data).pages.map(p=>p.source)).toEqual([1]);
  });
  it("adds amounts exactly per currency and gives no total for a cut list",()=>{
    expect(totals([field("a","0.10","number","EUR"),field("a","0.20","number","EUR"),field("a","-5","number","USD"),field("a",null,"number","EUR"),field("n","7","number")])).toBe("0.30 EUR, -5.00 USD");
    const rows=[[field("name","A"),field("amount","1.5","number","EUR")],[field("name","B"),field("amount","2.5","number","EUR")]];
    const slides:Deck["slides"]=[{kind:"table",title:"Deals",source:"deals",columns:["name","amount"],total:true}];
    const text=(more:boolean)=>textOf(layoutDeck(deck(slides),{...data,related:{deals:{rows,more}}}).pages[0]!.elements);
    expect(text(false)).toContain("Total\n4.00 EUR");
    expect(text(true)).not.toContain("Total");
  });
  it("turns a slide into movable elements that keep their placeholders",()=>{
    const free=toFree({kind:"cards",title:"{{name}}",style:"solid",items:[box("{{amount}}")]},deck([]),data);
    if(free?.kind!=="free")throw new Error("expected a free slide");
    const text=free.elements.flatMap(e=>e.type==="text"?[e.text]:[]);
    expect(text).toContain("{{name}}");expect(text).toContain("{{amount}}");expect(text).toContain("- {{name}}\n- second");
    expect(textOf(layoutDeck(deck([free]),data).pages[0]!.elements)).toContain("1,234,567.50 EUR");
    expect(toFree({kind:"table",title:"",source:"deals",columns:["name"]},deck([]),data)).toBeNull();
  });
  it("embeds pictures without stretching them and drops unused ones",()=>{
    const slides:Deck["slides"]=[{kind:"image",title:"Site",body:"Text",image:"i1",side:"left"}];
    const full=prune({...deck(slides),logo:"i2",images:{i1:picture,i2:picture,i3:picture}});
    expect(Object.keys(full.images!)).toEqual(["i1","i2"]);
    const {pages}=layoutDeck(full,data);
    const images=pages[0]!.elements.filter(e=>e.kind==="image");
    expect(images).toHaveLength(2);
    for(const e of images)expect(e.w/e.h).toBeCloseTo(2);
    const parts=presentationParts(pages,"violet","x",new Date(0),full.images);
    expect(parts.get("ppt/media/image1.png")).toBeInstanceOf(Uint8Array);
    expect(parts.get("ppt/slides/_rels/slide1.xml.rels")).toContain("../media/image2.png");
  });
});
describe("Word file",()=>{
  it("keeps all text, table rows and conditions",()=>{
    const long="very long value ".repeat(300).trim();
    const parts=documentParts({...deck([{kind:"cover",title:"{{name}}",subtitle:""},{kind:"text",title:"Hidden",body:"secret",when:{field:"industry",op:"filled",value:""}},
      {kind:"facts",title:"Facts",fields:["description"]},{kind:"table",title:"People",source:"contacts",columns:["email"]}]),footer:"{{workspace}}"},
      {...data,fields:[...data.fields.filter(f=>f.key!=="description"),field("description",long)]},"x",new Date(0));
    const body=parts.get("word/document.xml") as string;
    expect(body).toContain("Court &amp; Co &lt;b&gt;");expect(body).toContain(long);expect(body).toContain("ana39@example.test");
    expect(body).not.toContain("secret");
    expect(parts.get("word/footer1.xml")).toContain("Club");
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
