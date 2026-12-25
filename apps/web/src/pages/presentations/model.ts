/** Editable slides with {{field}} placeholders. The server validates the same shape (`presentationDeck`). */
import { formatAmount,formattedDate,labelOf } from "../record-data.js";

export type Slide=
  |{kind:"cover";title:string;subtitle:string}
  |{kind:"text";title:string;body:string}
  |{kind:"facts";title:string;fields:string[]}
  |{kind:"table";title:string;source:"contacts"|"deals";columns:string[]}
  |{kind:"timeline";title:string;steps:{label:string;date:string}[]};
export type ThemeName="violet"|"forest"|"berry";
export interface Deck {theme:ThemeName;footer:string;slides:Slide[]}
export interface Field {key:string;label:string|null;type:string;value:string|null;unit:string|null}
export interface RecordData {name:string;fields:Field[];related:Partial<Record<"contacts"|"deals",{rows:Field[][];more:boolean}>>}
export interface Context extends RecordData {workspace:string;me:string;today:string}

export const kinds:Record<Slide["kind"],string>={cover:"Title",text:"Text",facts:"Key facts",table:"Table",timeline:"Timeline"};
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

export function newSlide(kind:Slide["kind"],data:RecordData):Slide{
  if(kind==="cover")return {kind,title:"{{record_name}}",subtitle:""};
  if(kind==="text")return {kind,title:"New slide",body:""};
  if(kind==="facts")return {kind,title:"Key facts",fields:data.fields.filter(f=>f.value!==null).slice(0,6).map(f=>f.key)};
  if(kind==="timeline")return {kind,title:"Timeline",steps:[{label:"First step",date:""},{label:"Second step",date:""}]};
  const source=data.related.contacts?"contacts":"deals";
  return {kind,title:labelOf(source),source,columns:tableColumns[source]};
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
