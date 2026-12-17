import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { read } from "../api.js";
import { useWrite } from "../write.js";
import { ErrorState, Loading } from "../ui/states.js";
import { labelOf, type Definition } from "./record-data.js";

export type Labels = Record<string,string>;
interface Choice { value:string; label:Labels }
interface Options { currency?:string; max_length?:number; object?:string; values?:Choice[] }
export interface Metadata extends Definition {
  id?:string; version?:number; label:Labels; sharing_default?:string;
  type?:string; options?:Options|null; required?:boolean; sensitivity?:string;
}
const fieldTypes = ["text","long_text","email","phone","url","number","date","datetime","boolean","currency","picklist","multi_picklist","reference","user"];
export const title = (item: Definition) => item.display_label && item.display_label !== item.api_name ? item.display_label : labelOf(item.api_name);
export function useSettings() {
  return useQuery({queryKey:["workspace-settings"],queryFn:()=>read<{default_locale:string;default_currency:string|null}>("tenant.settings")});
}

export function ApiName({initial}:{initial?:string}) {
  return <label>API name<input name="api_name" aria-label="API name" required maxLength={63} pattern="[a-z][a-z0-9_]*"
    defaultValue={initial} readOnly={!!initial}/>
    {!initial && <small>Start with a lowercase letter. Use lowercase letters, digits and underscores.</small>}</label>;
}
function Choices({locale,existing}:{locale:string;existing:Choice[]}) {
  const [extra,setExtra] = useState<number[]>(existing.length ? [] : [0]);
  const [next,setNext] = useState(1);
  return <fieldset className="stack choices"><legend>Picklist choices</legend>
    {[...existing.map((c,index)=>({id:"old"+index,c})),...extra.map(index=>({id:"new"+index,c:null}))].map(({id,c},i)=>
      <div key={id} className="toolbar">
        <input aria-label={"Choice "+(i+1)+" label"} placeholder="Label" name="choiceLabel" required maxLength={200} defaultValue={c?.label[locale] ?? c?.label.en}/>
        <input aria-label={"Choice "+(i+1)+" value"} placeholder="Stored value" name="choiceValue" required readOnly={!!c} maxLength={100} pattern="[a-z0-9][a-z0-9_]*" defaultValue={c?.value}/>
        {!c && (existing.length+extra.length)>1 && <button className="quiet" type="button" onClick={()=>setExtra(extra.filter(n=>"new"+n!==id))}>Remove</button>}
      </div>)}
    <small>Stored values use lowercase letters, numbers and underscores. Existing values stay fixed to preserve records.</small>
    <div><button className="quiet" type="button" disabled={existing.length+extra.length>=500} onClick={()=>{setExtra([...extra,next]);setNext(next+1);}}>Add choice</button></div>
  </fieldset>;
}

export function DefinitionEditor({object,item,objects,close}:{object?:string;item?:Metadata;objects:Metadata[];close:()=>void}) {
  const {busy,save,feedback} = useWrite();
  const settings = useSettings();
  const navigate = useNavigate();
  const [type,setType] = useState(item?.type ?? "text");
  const [issue,setIssue] = useState("");
  if (settings.isError) return <ErrorState error={settings.error} action={<button onClick={close}>Cancel</button>}/>;
  if (settings.isPending) return <Loading/>;
  const locale=settings.data.default_locale;
  const kind=object?"field":"object";
  const options=item?.options;
  const choices=type==="picklist" || type==="multi_picklist";
  return <form className="stack panel definition-form" onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const text=(key:string)=>String(data.get(key)??"").trim();
    const api_name=text("api_name");
    const input:Record<string,unknown>={label:{...item?.label,[locale]:text("label")},
      ...(item&&!object&&!item.is_custom?{api_name,version:item.version??0}:item?{id:item.id,version:item.version}:{api_name,...(object?{object}:{})})};
    setIssue("");
    if (object) {
      if (!item) input.type=type;
      input.required=data.has("required");
      input.sensitivity=text("sensitivity");
      const opts:Options={...options};
      if (choices) {
        const labels=data.getAll("choiceLabel");
        const values=data.getAll("choiceValue").map(String);
        if(new Set(values).size!==values.length) {setIssue("Each choice needs a unique stored value.");return;}
        opts.values=values.map((value,i)=>({value,label:{...options?.values?.[i]?.label,[locale]:String(labels[i]).trim()}}));
      }
      if(type==="currency")opts.currency=text("currency").toUpperCase();
      if(type==="reference")opts.object=text("target");
      if(data.has("length")) {
        if(text("length"))opts.max_length=Number(text("length"));
        else delete opts.max_length;
      }
      if(options || Object.keys(opts).length)input.options=opts;
    } else input.sharing_default=text("sharing");
    void save(item&&!object&&!item.is_custom?"object.configure_standard":kind+(item?".update":".create"),input,()=>{
      close();
      if(!object&&!item)void navigate("/admin/objects/"+api_name);
    });
  }}>
    <h2>{item?"Edit":"New"} {kind}</h2>
    <div className="form-grid">
      <label>Display label<input name="label" required maxLength={200} pattern=".*[^ ].*" defaultValue={item?.label[locale]??item?.display_label}/></label>
      <ApiName initial={item?.api_name}/>
      {object ? <>
        <label>Field type<select value={type} onChange={e=>setType(e.target.value)} disabled={!!item}>{fieldTypes.map(t=><option key={t} value={t}>{labelOf(t)}</option>)}</select></label>
        <label>Sensitivity<select name="sensitivity" defaultValue={item?.sensitivity??"normal"}>{["normal","personal","restricted"].map(s=><option key={s} value={s}>{labelOf(s)}</option>)}</select></label>
        {type==="currency" && <label>Currency<input name="currency" defaultValue={options?.currency??settings.data.default_currency??""} required maxLength={3} pattern="[A-Za-z]{3}" placeholder="ISO code"/></label>}
        {type==="reference" && <label>Related object<select name="target" defaultValue={options?.object??""} required>
          <option value="">Select an object</option>{objects.map(o=><option key={o.api_name} value={o.api_name} disabled={!!item&&o.api_name!==options?.object}>{title(o)}</option>)}
        </select></label>}
        {(type==="text"||type==="long_text") && <label>Maximum characters<input name="length" type="number" min={1} max={100000} defaultValue={options?.max_length} placeholder={type==="text"?"255":"32000"}/></label>}
      </> : <label>Default sharing<select name="sharing" defaultValue={item?.sharing_default??"private"}>
        <option value="private">Private</option><option value="team_read">Team can read</option>
        <option value="tenant_read">Workspace can read</option><option value="tenant_read_write">Workspace can read and edit</option>
      </select></label>}
    </div>
    {object && choices && <Choices locale={locale} existing={options?.values??[]}/>}
    {object && <label><input type="checkbox" name="required" defaultChecked={item?.required}/> Required for new records</label>}
    <small>Editing the workspace label ({locale}). Other translations are preserved.</small>
    {issue && <p role="alert">{issue}</p>}{feedback}
    <div className="toolbar"><button className="button" disabled={busy}>{item?"Save":"Create"} {kind}</button>
      <button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}
