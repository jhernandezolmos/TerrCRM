import { useState } from "react";
import { labelOf } from "./record-data.js";

export type Conversions=Record<string,{type:string;options?:string[]}>;
export type Transforms=Record<string,{format?:string;separator?:string;choices?:Record<string,string>}>;
export type MappingReport={
  sample:number;extra:number;issues:string[];warnings:string[];sensitive:string[];hash:string;duplicates:number[];missing:number[];
  columns:{target:string;empty:number;invalid:number;invalidRows:number[];unmapped:string[]}[];
};
export type MappingInput={columns:Record<string,string>;source:string;defaults:Record<string,string|number|boolean>;transforms?:Transforms};
const fieldName=(name:string)=>labelOf(name.replaceAll("."," • "));
function rows(list:number[]){
  return list.slice(0,12).join(", ")+(list.length>12?" and "+(list.length-12)+" more":"");
}
export function ReviewReport({report}:{report:MappingReport}){
  return <section className="stack review-callout mapping-review" aria-label="Mapping review">
    <strong>{report.issues.length?"Mapping needs attention":"Mapping checked"} · {report.sample} rows</strong>
    {report.issues.map(issue=><p key={issue} role="alert">{issue}</p>)}
    {report.duplicates.length>0&&<p>Repeated IDs on rows {rows(report.duplicates)}</p>}
    {report.missing.length>0&&<p>Missing IDs on rows {rows(report.missing)}</p>}
    {report.warnings.map(warning=><p key={warning}>{warning}</p>)}
    {report.sensitive.length>0&&<p>Sensitive fields · {report.sensitive.map(fieldName).join(", ")}</p>}
    {report.columns.length>0&&<details>
      <summary>Field checks · {report.columns.length} mapped</summary>
      <div className="table-wrap" role="region" aria-label="Mapped field findings" tabIndex={0}>
        <table><thead><tr><th>Field</th><th>Empty cells</th><th>Invalid</th><th>Review</th></tr></thead>
          <tbody>{report.columns.map(f=><tr key={f.target}><td>{fieldName(f.target)}</td>
            <td>{f.empty}{report.sample?" ("+Math.round(100*f.empty/report.sample)+"%)":""}</td><td>{f.invalid}</td>
            <td>{f.invalidRows.length?"Rows "+rows(f.invalidRows):"—"}
              {f.unmapped.length>0&&<div>Unmatched options · {f.unmapped.join(", ")}</div>}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>}
  </section>;
}
export function SensitiveAck({report,value,set}:{report:MappingReport;value:boolean;set:(v:boolean)=>void}){
  return report.sensitive.length?<label><input type="checkbox" checked={value} onChange={e=>set(e.target.checked)}/> I reviewed the use of {report.sensitive.map(fieldName).join(", ")}.</label>:null;
}
export function ConversionFields({available,used,value,set}:{available:Conversions;used:string[];value:Transforms;set:(v:Transforms)=>void}){
  const [inputs,setInputs]=useState<Record<string,string>>({});
  return <>{[...new Set(used)].map(target=>{
    const f=available[target];
    if(!f||!["date","picklist","multi_picklist"].includes(f.type))return null;
    const transform=value[target]??{};
    const change=(v:Transforms[string])=>set({...value,[target]:{...transform,...v}});
    const input=inputs[target]?.trim()??"";
    return <details key={target}><summary>Convert {fieldName(target)}</summary><div className="stack">
      {f.type==="date"&&<label>Date format<select value={transform.format??"iso"} onChange={e=>change({format:e.target.value})}>
        <option value="iso">YYYY-MM-DD</option><option value="dmy">DD/MM/YYYY</option><option value="mdy">MM/DD/YYYY</option>
      </select></label>}
      {f.type==="multi_picklist"&&<label>Separate choices with<select value={transform.separator??""} onChange={e=>change({separator:e.target.value||undefined})}>
        <option value="">Semicolon or vertical bar</option><option value=",">Comma</option><option value=";">Semicolon</option><option value="|">Vertical bar</option>
      </select></label>}
      {!!f.options?.length&&<>
        <p>Identical values match automatically. Add a conversion for other names.</p>
        <div className="form-grid">
          <label>Source option<input value={inputs[target]??""} maxLength={200} onChange={e=>setInputs({...inputs,[target]:e.target.value})}/></label>
          <label>Use option<select value="" disabled={!input||input==="__proto__"} onChange={e=>{
            if(e.target.value){change({choices:{...transform.choices,[input]:e.target.value}});setInputs({...inputs,[target]:""});}
          }}><option value="">Choose to add</option>{f.options.map(o=><option key={o}>{o}</option>)}</select></label>
        </div>
        {Object.entries(transform.choices??{}).map(([k,v])=><div key={k} className="toolbar">
          <span>{k} → {v}</span><button type="button" className="quiet" onClick={()=>change({choices:Object.fromEntries(Object.entries(transform.choices??{}).filter(([a])=>a!==k))})}>Remove</button>
        </div>)}
      </>}
    </div></details>;
  })}</>;
}
