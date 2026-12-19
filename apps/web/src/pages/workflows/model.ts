import { useQuery } from "@tanstack/react-query";
import { read } from "../../api.js";
import { labelOf } from "../record-data.js";

export const root="/admin/workflows";
export type Member={user_id:string;display_name:string;email:string};
export type Field={name:string;label:string;type:string;required:boolean;create:boolean;update:boolean;options:unknown};
export type Stage={id:string;label:Record<string,string>;pipeline:string;kind:string};
export type Options={objects:string[];fields:Field[];stages:Stage[]};
export type Rule={field:string;op:string;value:string;previous?:boolean};
export type Filter={match:"all"|"any";filters:Rule[]};
export type Literal=string|string[]|boolean|number|null;
export type Binding={value:Literal}|{field:string}|{step:number};
export type Action="task"|"activity"|"create"|"update"|"stage"|"wait";
export type Step=Filter & (
  {type:"task"|"activity"|"update"|"create";object?:string;fields:Record<string,Binding>}|
  {type:"stage";stage_id:string;lost_reason?:string}|{type:"wait";minutes:number;until?:string}
);
export type Draft={
  api_name:string;object:string;label:Record<string,string>;run_as:string;
  definition:Filter & {trigger:{type:string;fields?:string[];frequency?:string;hour?:number;minute?:number;day?:number;offset?:number;field?:string};steps:Step[]};
};
export type Ref={id:string;version:number};
export type Revision=Ref & {number:number};
export type Current=Ref & {latest:number;active:number|null;status:string;reason:string|null};
export type Detail=Current & {draft:Draft;number:number;history:{number:number;created_at:string}[]};
export type Row=Current & {title:string;object_type:string;member:string|null;trigger:string;live_trigger:string|null;failed:number;api_name:string};
export type Outcome={step:number;type:string;status:string;error?:string};
export type Check={valid:boolean;issues:string[];hash:string|null};
export type Preview={status:string;steps:Outcome[];issues?:string[];changes?:Record<string,unknown>};
export type Run={id:string;workflow_id:string;number:number;label:Record<string,string>;record_id:string;object_type:string;api_name:string;
  created_at:string;due_at:string;status:string;results:Outcome[];error:string|null;attempts:number};

export const names:Record<Action,string>={task:"Create a task",activity:"Log an activity",update:"Update this record",
  create:"Create another record",stage:"Change the deal stage",wait:"Wait"};
export const triggers:Record<string,string>={record_created:"Record created",record_updated:"Record updated",
  scheduled:"Schedule",date_reached:"Relative to date",manual:"Manual from record",field_changed:"Field changed",stage_changed:"Stage changed"};
export function display(label:Record<string,string>,locale:string){
  return label[locale]||label.en||Object.values(label)[0]||"";
}
export const fieldName=(f:Field)=>f.label?f.label[0]!.toUpperCase()+f.label.slice(1):labelOf(f.name);
export const slug=(name:string)=>name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"")
  .replace(/^[^a-z]+/,"").replace(/[^a-z0-9]+/g,"_").slice(0,63).replace(/_+$/,"");
export function useOptions(run_as:string,object:string){
  return useQuery({queryKey:["workflow-options",run_as,object],enabled:!!run_as&&!!object,staleTime:30_000,
    queryFn:()=>read<Options>("workflow.options",{run_as,object})});
}

export function startStep(type:Action,object:string):Step{
  const filters:Filter={match:"all",filters:[]};
  switch(type){
    case "wait": return {...filters,type,minutes:60};
    case "activity": return {...filters,type,fields:{type:{value:"note"},subject:{value:""}}};
    case "stage": return {...filters,type,stage_id:""};
    case "task": return {...filters,type,fields:{subject:{value:""}}};
    case "create":return {...filters,type,object,fields:{}};
    case "update":return {...filters,type,fields:{}};
  }
}
export const templates=[
  {id:"follow",title:"Follow up with a new account",summary:"Create a linked task when an account is added.",icon:"task"},
  {id:"progress",title:"Record a stage change",summary:"Log a note on a deal each time its stage changes.",icon:"activity"},
  {id:"owner",title:"Hand over an account",summary:"Assign a handover task when an account changes hands.",icon:"owner"},
];
export function fresh(member:string,locale:string,template:string|null):Draft{
  const title=templates.find(t=>t.id===template)?.title??"";
  const progress=template==="progress";
  const owner=template==="owner";
  const step=startStep(progress?"activity":"task","account");
  if(title&&"fields" in step){
    step.fields.subject={value:progress?"Deal stage changed":owner?"Review your new account":"Follow up with the new account"};
    if(owner)step.fields.assignee_id={field:"owner_id"};
  }
  return {api_name:slug(title),label:{[locale]:title},object:progress?"deal":"account",run_as:member,
    definition:{trigger:owner?{type:"field_changed",fields:["owner_id"]}:{type:progress?"stage_changed":"record_created"},
      match:"all",filters:[],steps:[step]}};
}

/** Keep references attached to the original action when reordering. A removed
 * reference becomes incomplete, never the id of whichever step replaced it. */
export function reorder(steps:Step[],index:number,to:number){
  const next=steps.map((s,i)=>({s,i}));
  const [picked]=next.splice(index,1);
  if(to>=0)next.splice(to,0,picked!);
  return next.map(({s}):Step=>{
    if(!("fields" in s))return s;
    const fields=Object.fromEntries(Object.entries(s.fields).map(([field,b])=>{
      if(!("step" in b))return [field,b];
      const position=next.findIndex(v=>v.i===b.step-1);
      return [field,{step:position+1}];
    }));
    return {...s,fields};
  });
}
