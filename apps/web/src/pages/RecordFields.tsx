import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Lookup,ReferenceValue } from "./Lookup.js";
import { read } from "../api.js";
import { labelOf, show } from "./record-data.js";

interface Choice { value: string; label: Record<string, string> }
export interface Field {
  api_name: string;
  type: string;
  display_label?: string;
  access: "read" | "edit";
  custom: boolean;
  required: boolean;
  options?: { max_length?: number; currency?: string; object?: string; values?: Choice[] } | null;
}
export interface EditorType {
  id:string;display_label:string;can_use:boolean;is_default:boolean;required_fields:string[];
  picklist_values:Record<string,string[]>;pipeline_id:string|null;
}
interface Description {
  fields: Field[];
  record_types: EditorType[];
}
type Values = Record<string, unknown>;

export function useDescription(object: string, enabled = true) {
  return useQuery({
    queryKey: ["description", object], enabled,
    queryFn: () => read<Description>("schema.describe", { object }),
  });
}

function localTime(value: unknown): string {
  if (!value) return "";
  const date = new Date(String(value));
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function label(field: Field) {
  return field.display_label || labelOf(field.api_name);
}

function optionLabel(option: Choice) {
  return option.label[document.documentElement.lang] ?? option.label.en ?? Object.values(option.label)[0] ?? option.value;
}

export function CustomInput({ field, value }: { field: Field; value: unknown }) {
  const name = "custom."+field.api_name;
  const title = label(field);
  const options = field.options;
  const initial = String(value ?? "");
  const choices = options?.values ?? [];
  const caption = <span>{title}{field.required && <span aria-hidden="true"> *</span>}</span>;
  if (field.type === "currency") {
    const money = value as { amount: string; currency: string } | undefined;
    return <fieldset className="money-field">
      <legend>{caption}</legend>
      <input aria-label={title+" amount"} name={name} defaultValue={money?.amount} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" placeholder="0.00"/>
      <input aria-label={title+" currency"} name={name+".currency"} defaultValue={money?.currency ?? options?.currency} maxLength={3} pattern="[a-zA-Z]{3}" placeholder="ISO"/>
    </fieldset>;
  }
  if (field.type === "multi_picklist") {
    const selected = Array.isArray(value) ? value : [];
    return <fieldset className="choice-field"><legend>{caption}</legend>
      {choices.map(c => <label key={c.value}><input name={name} type="checkbox" value={c.value} defaultChecked={selected.includes(c.value)}/> {optionLabel(c)}</label>)}
    </fieldset>;
  }
  if (field.type === "picklist" || field.type === "boolean") {
    return <label>{caption}<select name={name} defaultValue={initial} aria-label={title}>
      <option value="">Unspecified</option>
      {field.type === "boolean" ? <><option value="true">Yes</option><option value="false">No</option></> :
        choices.map(c => <option key={c.value} value={c.value}>{optionLabel(c)}</option>)}
    </select></label>;
  }
  if (field.type === "long_text") {
    return <label>{caption}<textarea name={name} aria-label={title} defaultValue={initial} maxLength={options?.max_length ?? 32000}/></label>;
  }
  const native: Record<string, string> = { phone:"tel", email:"email", date:"date", datetime:"datetime-local", number:"number", url:"url" };
  if(field.type==="user"||field.type==="reference"&&options?.object)return <Lookup
    object={field.type==="user"?"$user":options!.object!} name={name} value={initial} label={title}/>;
  return <label>{caption}<input type={native[field.type] ?? "text"} name={name} aria-label={title}
    step={field.type==="number" ? "any" : field.type==="datetime" ? 1 : undefined}
    defaultValue={field.type==="datetime" ? localTime(value) : initial}
    maxLength={options?.max_length}/></label>;
}

export function TypeSelector({description,typeId,creating,change,pipelineId}:{
  description:Description;typeId:string;creating:boolean;change:(id:string)=>void;pipelineId?:string|undefined
}){
  const types=description.record_types.filter(t=>t.can_use);
  const preferred=creating&&types.find(t=>t.is_default);
  if(!types.length||!description.fields.some(f=>f.api_name==="record_type_id"&&f.access==="edit"))return null;
  return <label>Record type<select aria-label="Record type" name="record_type_id" value={typeId} onChange={e=>change(e.target.value)}>
    <option value="">{preferred?"Default · "+preferred.display_label:creating?"Default":"No type"}</option>
    {typeId&&!types.some(t=>t.id===typeId)&&<option value={typeId}>Current type</option>}
    {types.map(t=><option key={t.id} value={t.id} disabled={!!(pipelineId&&t.pipeline_id&&pipelineId!==t.pipeline_id)}>{t.display_label}</option>)}
  </select></label>;
}

export function chosenType(description:Description,id:string,creating:boolean){
  return description.record_types.find(t=>id?t.id===id:creating&&t.is_default);
}

export function RecordFields({description,values,typeId,creating=false,external=false}:{
  description:Description;values:Values;typeId:string;creating?:boolean;external?:boolean
}){
  const [picked,setPicked]=useState(typeId);
  const selected=external?typeId:picked;
  const type=chosenType(description,selected,creating);
  const fields=description.fields.filter(f=>f.custom&&f.access==="edit").map(f=>{
    const allowed=type?.picklist_values[f.api_name];
    const options=f.options;
    const choices=options?.values;
    const required=f.required||!!type?.required_fields.includes(f.api_name);
    if(!options||!choices||!allowed)return {...f,required};
    return {...f,required,options:{...options,values:choices.filter(c=>allowed.includes(c.value))}};
  });
  return <>
    {!external&&<TypeSelector description={description} typeId={picked} creating={creating} change={setPicked}/>}
    {!!fields.length&&<section className="stack"><h3>Custom fields</h3>
      {fields.some(f=>f.required)&&<small>* Required unless the workspace supplies a default.</small>}
      <div className="form-grid">{fields.map(f=><CustomInput key={f.api_name} field={f} value={values[f.api_name]}/>)}</div>
    </section>}
  </>;
}

/** Send a sparse patch. Untouched values, including defaults and timestamps, stay with the server. */
export function customPatch(description: Description, data: FormData, touched: Set<string>) {
  const patch: Values = {};
  for (const f of description.fields) {
    const key = f.api_name;
    const name = "custom."+key;
    if (!f.custom || f.access!=="edit" || !touched.has(name)) continue;
    const raw = String(data.get(name) ?? "");
    if (f.type === "multi_picklist") patch[key] = data.getAll(name);
    else if (!raw) patch[key] = null;
    else if (f.type === "number") patch[key] = Number(raw);
    else if (f.type === "boolean") patch[key] = raw === "true";
    else if (f.type === "datetime") patch[key] = new Date(raw).toISOString();
    else if (f.type === "currency") patch[key] = {amount:raw, currency:data.get(name+".currency") || undefined};
    else patch[key] = raw;
  }
  return patch;
}

export function CustomProperties({object, values}: {object: string; values: Values}) {
  const description = useDescription(object);
  return <>{description.data?.fields.filter(f => f.custom && values[f.api_name] != null).map(f => {
    const raw = values[f.api_name];
    const choice = (v: unknown) => {
      const c = f.options?.values?.find(o => o.value === v);
      return c ? optionLabel(c) : show(v);
    };
    const money = raw as { amount:string; currency:string };
    const text = f.type === "currency" ? money.amount+" "+money.currency :
      f.type==="boolean" ? (raw ? "Yes" : "No") : Array.isArray(raw) ? raw.map(choice).join(", ") : choice(raw);
    return <div key={f.api_name}><dt>{label(f)}</dt><dd>{(f.type==="user"||f.type==="reference"&&f.options?.object)&&typeof raw==="string"?<ReferenceValue object={f.type==="user"?"$user":f.options!.object!} id={raw}/>:text}</dd></div>;
  })}</>;
}
