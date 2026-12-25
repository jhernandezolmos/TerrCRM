/** Editable slides with {{field}} placeholders. The server validates the same shape (`presentationDeck`). */
import { formatAmount,formattedDate,labelOf } from "../record-data.js";

export type Color="ink"|"white"|"dark"|"soft"|"accent"|"muted"|"light";
export interface Box {x:number;y:number;w:number;h:number}
export type FreeElement=
  |Box&{type:"text";text:string;size:number;color:Color;bold:boolean;align:"left"|"center"|"right";anchor:"top"|"middle"|"bottom";heading:boolean}
  |Box&{type:"shape";shape:"rect"|"roundRect"|"ellipse";fill:Color;outline:boolean}
  |Box&{type:"image";image:string};
export type CardStyle="outline"|"solid"|"columns"|"stats"|"steps";
export interface Condition {field:string;op:"filled"|"empty"|"eq"|"neq"|"gt"|"lt";value:string}
export type Slide=SlideContent&{when?:Condition|undefined};
type SlideContent=
  |{kind:"cover";title:string;subtitle:string}
  |{kind:"text";title:string;body:string}
  |{kind:"facts";title:string;fields:string[]}
  |{kind:"table";title:string;source:"contacts"|"deals";columns:string[];total?:boolean|undefined}
  |{kind:"timeline";title:string;steps:{label:string;date:string}[]}
  |{kind:"cards";title:string;style:CardStyle;items:{title:string;body:string}[]}
  |{kind:"image";title:string;body:string;image:string|null;side:"left"|"right"}
  |{kind:"free";title:string;background:"white"|"soft"|"dark";elements:FreeElement[]};
export interface Picture {data:string;w:number;h:number}
export type ThemeName="violet"|"forest"|"berry";
export interface Deck {theme:ThemeName;footer:string;slides:Slide[];logo?:string|null|undefined;images?:Record<string,Picture>|undefined}
export interface Field {key:string;label:string|null;type:string;value:string|null;unit:string|null}
export interface RecordData {name:string;fields:Field[];related:Partial<Record<"contacts"|"deals",{rows:Field[][];more:boolean}>>}
export interface Context extends RecordData {workspace:string;me:string;today:string}

export const kinds:Record<Slide["kind"],string>={cover:"Title",text:"Text",facts:"Key facts",table:"Table",timeline:"Timeline",cards:"Cards",image:"Image and text",free:"Free layout"};
export const cardStyles:Record<CardStyle,string>={outline:"Outline boxes",solid:"Solid boxes",columns:"Columns",stats:"Big numbers",steps:"Steps"};
export const conditions:Record<Condition["op"],string>={filled:"is filled",empty:"is empty",eq:"is",neq:"is not",gt:"is more than",lt:"is less than"};
export const MAX_DECK_LENGTH=900_000;
export const MAX_SLIDES=40;

export function fieldLabel(f:Pick<Field,"key"|"label">){
  const [parent,key]=f.key.includes(".")?f.key.split("."):[undefined,f.key];
  const name=f.label??labelOf(key!);
  return parent?labelOf(parent)+" "+name.charAt(0).toLowerCase()+name.slice(1):name;
}
export function fieldText(f:Field|undefined){
  if(!f||f.value===null)return "";
  if(f.unit)return formatAmount(f.value,f.unit);
  if(f.type==="date"||f.type==="datetime")return formattedDate(f.value,f.type==="datetime");
  if(f.type==="boolean")return f.value==="true"?"Yes":"No";
  if(f.key==="probability"||f.key.endsWith(".probability"))return f.value+"%";
  return f.value;
}

const token=/\{\{\s*([a-z][a-z0-9_.]*)\s*(?:\|\s*default:\s*"([^"]*)"\s*)?\}\}/g;
/** Replaces placeholders once, so a CRM value containing braces stays plain text. */
export function merge(text:string,data:Context,missing:Set<string>){
  return text.replace(token,(_all,key:string,fallback?:string)=>{
    const special:Record<string,string>={record_name:data.name,workspace:data.workspace,me:data.me,today:data.today};
    const value=Object.hasOwn(special,key)?special[key]!:fieldText(data.fields.find(f=>f.key===key));
    if(!value&&fallback===undefined)missing.add(key);
    return value||fallback||"";
  });
}

/** Compares the stored value, not its display text. ISO dates sort as text. */
export function visible(slide:Slide,data:Pick<RecordData,"fields">){
  const rule=slide.when;
  if(!rule)return true;
  const value=data.fields.find(f=>f.key===rule.field)?.value??"";
  if(rule.op==="filled")return value!=="";
  if(rule.op==="empty")return value==="";
  const a=value.trim().toLowerCase(),b=rule.value.trim().toLowerCase();
  const numeric=a!==""&&b!==""&&Number.isFinite(Number(a))&&Number.isFinite(Number(b));
  const order=numeric?Number(a)-Number(b):a<b?-1:a>b?1:0;
  if(rule.op==="eq")return order===0;
  if(rule.op==="neq")return order!==0;
  return a!==""&&(rule.op==="gt"?order>0:order<0);
}
/** Drops pictures no slide uses, so removing one also frees its space. */
export function prune(deck:Deck):Deck{
  const used=new Set<string|null|undefined>([deck.logo,...deck.slides.flatMap(s=>s.kind==="image"?[s.image]:s.kind==="free"?s.elements.map(e=>e.type==="image"?e.image:null):[])]);
  return {...deck,images:Object.fromEntries(Object.entries(deck.images??{}).filter(([id])=>used.has(id)))};
}
/** Exact sums per currency, without floating point. */
export function totals(fields:(Field|undefined)[]){
  const sums=new Map<string,bigint>();
  for(const f of fields){
    const m=f?.unit&&f.value?/^(-?)(\d+)(?:\.(\d{1,2})\d*)?$/.exec(f.value):null;
    if(!m)continue;
    const cents=BigInt(m[2]!+(m[3]??"").padEnd(2,"0"))*(m[1]?-1n:1n);
    sums.set(f!.unit!,(sums.get(f!.unit!)??0n)+cents);
  }
  return [...sums].map(([unit,cents])=>{
    const digits=String(cents<0n?-cents:cents).padStart(3,"0");
    return formatAmount((cents<0n?"-":"")+digits.slice(0,-2)+"."+digits.slice(-2),unit);
  }).join(", ");
}

export function newSlide(kind:Slide["kind"],data:RecordData):Slide{
  if(kind==="cover")return {kind,title:"{{record_name}}",subtitle:""};
  if(kind==="text")return {kind,title:"New slide",body:""};
  if(kind==="facts")return {kind,title:"Key facts",fields:data.fields.filter(f=>f.value!==null).slice(0,6).map(f=>f.key)};
  if(kind==="timeline")return {kind,title:"Timeline",steps:[{label:"First step",date:""},{label:"Second step",date:""}]};
  if(kind==="cards")return {kind,title:"Highlights",style:"outline",items:[{title:"Scope",body:""},{title:"Value",body:""},{title:"Risks",body:""}]};
  if(kind==="image")return {kind,title:"New slide",body:"",image:null,side:"right"};
  if(kind==="free")return {kind,title:"Free layout",background:"white",elements:[
    {type:"text",x:.7,y:.6,w:11.9,h:.95,text:"New slide",size:32,color:"dark",bold:true,align:"left",anchor:"middle",heading:true}]};
  const source=data.related.contacts?"contacts":"deals";
  return {kind,title:labelOf(source),source,columns:tableColumns[source]};
}
/** The merged table, shared by the slide and Word layouts. */
export function tableContent(slide:Extract<Slide,{kind:"table"}>,data:Pick<RecordData,"related">):{note:string}|{head:string[];rows:string[][];total:boolean;more:string}{
  const related=data.related[slide.source];
  if(!related)return {note:"You can’t export "+slide.source+" for this record."};
  if(!related.rows.length)return {note:"No "+slide.source+" to show."};
  const keys=slide.columns.filter(k=>related.rows[0]!.some(f=>f.key===k));
  if(!keys.length)return {note:"No columns available."};
  const rows=related.rows.map(row=>keys.map(k=>fieldText(row.find(f=>f.key===k))||"—"));
  // A total of the first 100 rows would look like the whole amount, so a cut list has none.
  const sums=slide.total&&!related.more?keys.map(k=>totals(related.rows.map(r=>r.find(f=>f.key===k)))):[];
  const total=sums.some(Boolean),label=sums.findIndex(s=>!s);
  if(total)rows.push(sums.map((s,i)=>i===label?"Total":s&&label<0?"Total "+s:s));
  return {head:keys.map(k=>fieldLabel(related.rows[0]!.find(f=>f.key===k)!)),rows,total,more:related.more?"Only the first 100 "+slide.source+" are included.":""};
}
export const tableColumns={contacts:["first_name","last_name","title","email"],deals:["name","stage","amount","close_date"]};

const cover=(subtitle:string):Slide=>({kind:"cover",title:"{{record_name}}",subtitle});
export interface Starter {id:string;name:string;deck:Deck}
export function starters(object:string):Starter[]{
  const deck=(id:string,name:string,slides:Slide[],theme:ThemeName="violet"):Starter=>({id,name,deck:{theme,footer:"{{workspace}}",slides}});
  if(object==="account")return [
    deck("overview","Account overview",[
      cover("Account overview · {{today}}"),
      {kind:"facts",title:"At a glance",fields:["industry","employee_count","annual_revenue","country","website","owner"]},
      {kind:"table",title:"People",source:"contacts",columns:tableColumns.contacts},
      {kind:"table",title:"Deals",source:"deals",columns:tableColumns.deals},
      {kind:"text",title:"Next steps",body:"- Agree the next meeting\n- Confirm who decides"},
    ]),
    deck("meeting","Meeting briefing",[
      cover("Meeting briefing · {{today}}"),
      {kind:"text",title:"Goals for this meeting",body:"- What we want to learn\n- What we want to agree"},
      {kind:"table",title:"Who we are meeting",source:"contacts",columns:tableColumns.contacts},
      {kind:"text",title:"Next steps",body:"- Owner and date for each action"},
    ],"forest"),
  ];
  if(object==="deal")return [
    deck("proposal","Proposal",[
      cover("Proposal for {{account.name | default: \"your team\"}} · {{today}}"),
      {kind:"text",title:"What we propose",body:"{{description | default: \"Describe the proposal here.\"}}"},
      {kind:"facts",title:"Summary",fields:["amount","close_date","owner"]},
      {kind:"timeline",title:"Timeline",steps:[{label:"Proposal",date:"{{today}}"},{label:"Decision",date:"{{close_date | default: \"To agree\"}}"},{label:"Start",date:"To agree"}]},
      {kind:"text",title:"Next steps",body:"- {{next_step | default: \"Agree the next step\"}}"},
    ]),
    deck("onepager","One-pager",[
      {kind:"facts",title:"{{record_name}}",fields:["account.name","amount","close_date","stage"]},
      {kind:"cards",title:"In short",style:"outline",items:[{title:"Scope",body:"{{description | default: \"What is included\"}}"},{title:"Value",body:"What the customer gains"},{title:"Risks",body:"What could delay it"},{title:"Next step",body:"{{next_step | default: \"To agree\"}}"}]},
      {kind:"timeline",title:"Milestones",steps:[{label:"Contract signed",date:"{{close_date | default: \"To agree\"}}"},{label:"Kick-off",date:"To agree"},{label:"Delivery",date:"To agree"}]},
    ],"forest"),
    deck("review","Deal review",[
      cover("Deal review · {{today}}"),
      {kind:"facts",title:"Where it stands",fields:["stage","amount","probability","close_date","account.name","owner"]},
      {kind:"table",title:"Buying committee",source:"contacts",columns:tableColumns.contacts},
      {kind:"text",title:"Next steps",body:"- {{next_step | default: \"Agree the next step\"}}"},
    ],"berry"),
  ];
  return [deck("summary","Record summary",[
    cover("{{today}}"),
    {kind:"facts",title:"Key facts",fields:object==="contact"?["title","account.name","email","phone","owner"]:["name","owner","created_at","updated_at"]},
    {kind:"text",title:"Notes",body:"- Add your notes"},
  ])];
}
