import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { read } from "../api.js";
import { ErrorState } from "../ui/states.js";

interface Choice {id:string;name:string;object:string;label?:string}
interface Group {items:Choice[]}
export function recordPath(object:string,id:string){
  if(["task","activity"].includes(object))return "/work/"+object+"/"+id;
  return (["account","contact","deal"].includes(object)?"/"+object+"s":"/objects/"+object)+"/"+id;
}

export function useDebounced(value:string,ms=280){
  const [delayed,setDelayed]=useState(value);
  useEffect(()=>{
    const timer=window.setTimeout(()=>setDelayed(value.trim()),ms);
    return ()=>window.clearTimeout(timer);
  },[value,ms]);
  return delayed;
}
function find(object:string,q:string,id?:string){
  return object==="$user"||object==="$team"?read<Group>("lookup.directory",{kind:object.slice(1),q,id}):
    read<Group>("lookup.records",{object,q,id});
}
function useChoice(object:string,id:string,enabled=true){
  return useQuery({queryKey:["picker",object,"selected",id],queryFn:()=>find(object,"",id),enabled:!!id&&enabled});
}
export function ReferenceValue({object,id}:{object:string;id:string}){
  const item=useChoice(object,id);
  if(item.isError)return <span>Unavailable</span>;
  if(item.isPending)return <span>Loading…</span>;
  const choice=item.data.items[0];
  return !choice?<span>Unavailable</span>:object.startsWith("$")?<>{choice.name}</>:<Link to={recordPath(object,id)}>{choice.name}</Link>;
}
interface Props {object:string;name:string;label:string;value?:string;required?:boolean;onSelect?:(id:string)=>void}
export function Lookup({object,name,label,value="",required,onSelect}:Props){
  const [text,setText]=useState("");
  const q=useDebounced(text);
  const [id,setId]=useState(value);
  const result=useQuery({queryKey:["picker",object,"choices",q],queryFn:()=>find(object,q)});
  const options=result.data?.items??[];
  const needId=!!id&&!options.some(v=>v.id===id);
  const current=useChoice(object,id,needId&&!result.isPending);
  const counts=new Map<string,number>();
  for(const item of options)counts.set(item.name,(counts.get(item.name)??0)+1);
  return <div className="lookup">
    <label>Find {label.toLowerCase()}<input type="search" autoComplete="off" maxLength={200} value={text} placeholder="Search by name" onChange={e=>setText(e.target.value)}
      onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}}/></label>
    <label>{label}<select aria-label={label} name={name} value={id} required={required} onChange={e=>{setId(e.target.value);onSelect?.(e.target.value);}}>
      <option value="">{result.isPending?"Loading…":!options.length?"No matches":"Select "+label.toLowerCase()}</option>
      {needId&&<option value={id}>{current.data?.items[0]?.name??"Current selection"}</option>}
      {options.map(o=><option key={o.id} value={o.id}>{o.name}{(counts.get(o.name)??0)>1?" · "+o.id.slice(-6):""}</option>)}
    </select></label>
    {result.isError&&<ErrorState error={result.error} title="Could not load choices"/>}
  </div>;
}
