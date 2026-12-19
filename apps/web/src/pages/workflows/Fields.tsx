import { ErrorState, Loading } from "../../ui/states.js";
import { Lookup } from "../Lookup.js";
import { labelOf } from "../record-data.js";
import { display, fieldName, names, startStep, useOptions, type Action, type Binding, type Draft, type Field, type Filter,
  type Literal, type Options, type Rule, type Step } from "./model.js";

const operators:Record<string,string>={eq:"is",neq:"is not",contains:"contains",starts:"starts with",empty:"is empty",filled:"is filled",
  gt:"greater than",gte:"at least",lt:"less than",lte:"at most"};
const typedChoices:Record<string,string[]>={priority:["low","normal","high"],type:["note","call","meeting"],
  direction:["inbound","outbound"],language:["en","es","de"]};

function Missing({available,value}:{available:boolean;value:string}){
  return !available&&value?<option value={value}>Unavailable · {value}</option>:null;
}
export function Fields({options}:{options:Field[]}){
  return <>{options.map(f=><option key={f.name} value={f.name}>{fieldName(f)}</option>)}</>;
}
export function Conditions({value,fields,prior=false,onChange}:{value:Filter;fields:Field[];prior?:boolean;onChange:(v:Filter)=>void}){
  const {match,filters}=value;
  const set=(rules:Rule[])=>onChange({match,filters:rules});
  return <div className="wf-group">
    <div className="toolbar">
      <strong>Conditions</strong>
      {filters.length>1&&<select aria-label="Match conditions" value={match}
        onChange={e=>onChange({filters,match:e.target.value==="all"?"all":"any"})}>
        <option value="all">Match all</option><option value="any">Match any</option></select>}
      {!filters.length&&<span className="wf-muted">Always</span>}
      <button className="quiet wf-end" type="button" disabled={!fields.length||filters.length>=10}
        onClick={()=>set([...filters,{field:"",op:"eq",value:""}])}>+ Add condition</button>
    </div>
    {filters.map((r,i)=>{
      const edit=(changes:Partial<Rule>)=>set(filters.map((x,j)=>i===j?{...r,...changes}:x));
      const field=fields.find(f=>f.name===r.field);
      return <div className="wf-line" key={i}>
        {(prior||r.previous)&&<label>When<select value={r.previous?"previous":"current"} onChange={e=>edit({previous:e.target.value==="previous"})}>
          <option value="current">Current</option><option value="previous">Previous</option></select></label>}
        <label>Field<select required value={r.field} onChange={e=>edit({field:e.target.value,value:""})}>
          <option value="">Choose field</option><Missing available={!!field} value={r.field}/><Fields options={fields}/>
        </select></label>
        <label>Comparison<select value={r.op} onChange={e=>edit({op:e.target.value})}>
          {Object.entries(operators).map(([v,l])=><option key={v} value={v}>{l}</option>)}
        </select></label>
        {!["empty","filled"].includes(r.op)&&<label>Compare with<input required maxLength={500}
          type={field?.type==="date"?"date":field?.type==="number"?"number":"text"} step="any"
          value={r.value} onChange={e=>edit({value:e.target.value})}/></label>}
        <button type="button" className="wf-icon" aria-label={"Remove condition "+(i+1)} onClick={()=>set(filters.filter((_,j)=>i!==j))}>×</button>
      </div>;
    })}
  </div>;
}

function Fixed({field,value,onChange,locale}:{field:Field;value:Literal;onChange:(v:Literal)=>void;locale:string}){
  const {name,type}=field;
  const opts=field.options as {values?:{value:string;label:Record<string,string>}[];object?:string}|null;
  const lookup=type==="user"||["owner_id","assignee_id"].includes(name)?"$user":name==="team_id"?"$team":
    type==="reference"?opts?.object:name==="account_id"?"account":name==="contact_id"?"contact":null;
  if(lookup)return <Lookup key={lookup+String(value)} name={name} object={lookup} label={fieldName(field)} value={String(value??"")} required onSelect={onChange}/>;
  const choices=type==="boolean"?["true","false"]:typedChoices[name]??opts?.values?.map(o=>o.value);
  const multi=type==="multi_picklist";
  if(choices)return <label>{fieldName(field)}<select required multiple={multi} value={Array.isArray(value)?value:String(value??"")}
    onChange={e=>onChange(multi?Array.from(e.target.selectedOptions,o=>o.value):type==="boolean"?e.target.value==="true":e.target.value)}>
    {!multi&&<option value="">Select value</option>}
    {choices.map(v=>{
      const option=opts?.values?.find(o=>o.value===v);
      return <option key={v} value={v}>{option?display(option.label,locale):labelOf(v)}</option>;
    })}
  </select></label>;
  return <label>{fieldName(field)}<input required maxLength={4000} type={["number","date","email","url"].includes(type)?type:"text"}
    step="any" value={String(value??"")} onChange={e=>onChange(type==="number"&&e.target.value?e.target.valueAsNumber:e.target.value)}/></label>;
}
function Mapping({step,fields,source,before,locale,set}:{step:Extract<Step,{fields:unknown}>;fields:Field[];source:Field[];
  before:Step[];locale:string;set:(s:Step)=>void}){
  const available=fields.filter(f=>step.type==="update"?f.update:f.create);
  const unused=available.filter(f=>!Object.hasOwn(step.fields,f.name));
  const assign=(name:string,b:Binding)=>set({...step,fields:{...step.fields,[name]:b}});
  const inputs=source.some(f=>f.name==="id")?source:[{name:"id",label:"Record ID",type:"text",create:false,update:false,required:true,options:null},...source];
  const entries=Object.entries(step.fields);
  return <div className="wf-group">
    {entries.map(([key,b])=>{
      const field=available.find(f=>f.name===key);
      const mode="field" in b?"field":"step" in b?"step":b.value===null?"clear":"value";
      return <div className="wf-line" key={key}>
        <label>Set field<select value={key} onChange={e=>set({...step,fields:Object.fromEntries(entries.map(([name,v])=>
          name===key?[e.target.value,{value:""}]:[name,v]))})}>
          <Missing value={key} available={!!field}/><Fields options={available.filter(f=>f.name===key||unused.includes(f))}/>
        </select></label>
        <label>Use<select value={mode} onChange={e=>assign(key,e.target.value==="field"?{field:""}:e.target.value==="step"?{step:0}:
          {value:e.target.value==="clear"?null:""})}>
          <option value="value">Fixed value</option><option value="field">Record field</option>
          {(before.some(s=>s.type!=="wait")||mode==="step")&&<option value="step">Earlier result</option>}
          {((step.type==="update"&&!field?.required)||mode==="clear")&&<option value="clear">Clear value</option>}
        </select></label>
        {"field" in b?<label>Source field<select value={b.field} required onChange={e=>assign(key,{field:e.target.value})}>
          <option value="">Choose field</option><Missing value={b.field} available={inputs.some(f=>f.name===b.field)}/><Fields options={inputs}/>
        </select></label>:"step" in b?<label>Result ID<select required value={b.step<=before.length&&b.step?b.step:""}
          onChange={e=>assign(key,{step:Number(e.target.value)})}><option value="">Choose step</option>
          {before.map((s,i)=>s.type!=="wait"&&<option key={i} value={i+1}>{i+1} · {names[s.type]}</option>)}
        </select></label>:field&&b.value!==null?<Fixed field={field} value={b.value} locale={locale} onChange={value=>assign(key,{value})}/>:null}
        <button type="button" className="wf-icon" aria-label={"Remove "+labelOf(key)} onClick={()=>set({...step,
          fields:Object.fromEntries(entries.filter(([k])=>k!==key))})}>×</button>
      </div>;
    })}
    {unused.length>0&&entries.length<25&&<label className="wf-add-field">Add field<select value="" required={!entries.length}
      onChange={e=>{if(e.target.value)assign(e.target.value,{value:""});}}>
      <option value="">Choose a field to set</option><Fields options={unused}/></select></label>}
    {!available.length&&<p role="alert">This member has no writable fields for this action. Choose a different action or member.</p>}
  </div>;
}

export function ActionEditor({draft,index,options,locale,set}:{draft:Draft;index:number;options:Options;locale:string;set:(s:Step)=>void}){
  const step=draft.definition.steps[index]!;
  const dest=step.type==="create"?step.object??"":step.type==="task"||step.type==="activity"?step.type:draft.object;
  const result=useOptions(draft.run_as,dest);
  const stage=step.type==="stage"?options.stages.find(s=>s.id===step.stage_id):null;
  return <>
    <div className="wf-pair">
      <label>Action<select value={step.type} onChange={e=>set({...startStep(e.target.value as Action,draft.object),match:step.match,filters:step.filters})}>
        {Object.entries(names).filter(([k])=>k!=="stage"||draft.object==="deal"||step.type==="stage").map(([v,l])=><option value={v} key={v}>{l}</option>)}
      </select></label>
      {step.type==="wait"&&<label>Resume<select value={step.until??""} onChange={e=>set({...step,until:e.target.value||undefined})}>
        <option value="">After a delay</option>{options.fields.filter(f=>["date","datetime"].includes(f.type)).map(f=><option key={f.name} value={f.name}>At {f.label} (UTC)</option>)}</select></label>}
      {step.type==="wait"&&!step.until&&<label>Wait in minutes<input type="number" min={1} max={43200} required value={step.minutes||""}
        onChange={e=>set({...step,minutes:Number(e.target.value)})}/></label>}
      {step.type==="stage"&&<><label>New stage<select required value={step.stage_id} onChange={e=>set({...step,stage_id:e.target.value,lost_reason:undefined})}>
        <option value="">Select a stage</option>
        {options.stages.map(s=><option key={s.id} value={s.id}>{labelOf(s.pipeline)} · {display(s.label,locale)}</option>)}
      </select></label>
        {stage?.kind==="lost"&&<label>Loss reason<input required maxLength={200} value={step.lost_reason??""} onChange={e=>set({...step,lost_reason:e.target.value})}/></label>}</>}
      {step.type==="create"&&<label>New record type<select value={step.object} onChange={e=>set({...step,object:e.target.value,fields:{}})}>
        {options.objects.map(o=><option key={o} value={o}>{labelOf(o)}</option>)}
      </select></label>}
    </div>
    {["task","activity"].includes(step.type)&&!["task","activity"].includes(draft.object)&&<p className="wf-muted">Terr links this to the triggering {labelOf(draft.object).toLowerCase()}.</p>}
    {result.isError?<ErrorState title="Check member access" error={result.error}/>:result.isPending?<Loading/>:
      "fields" in step?<Mapping step={step} fields={result.data.fields} source={options.fields}
        before={draft.definition.steps.slice(0,index)} locale={locale} set={set}/>:null}
    <Conditions value={step} fields={options.fields} onChange={changes=>set({...step,...changes})}/>
  </>;
}
