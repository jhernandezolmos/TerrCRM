import { useState } from "react";
import { Lookup } from "./Lookup.js";
import { labelOf, type Kind, type Row } from "./record-data.js";

const primary={
  account:["name","website","industry","phone","country","description"],
  contact:["first_name","last_name","title","email","phone","mobile","account_id","linkedin_url"],
  deal:["name","account_id","amount","currency","close_date","next_step","next_step_date","description"],
  record:["name"]
};
const more:Record<Kind,[string,string[]][]>={
  account:[
    ["Company details",["domain","language","vat_id","employee_count","annual_revenue","annual_revenue_currency","parent_account_id"]],
    ["Billing address",["billing_address"]],["Shipping address",["shipping_address"]]
  ],
  contact:[
    ["Contact preferences",["language","do_not_contact","lawful_basis","consent_at","consent_source"]],
    ["Mailing address",["mailing_address"]]
  ],
  deal:[["Forecast and outcome",["probability","lost_reason"]]],
  record:[]
};
const ownership:[string,string[]]=["Ownership",["owner_id","team_id"]];
const integer=new Set(["employee_count","probability"]);
const targets:Record<string,string>={account_id:"account",parent_account_id:"account",owner_id:"$user",team_id:"$team"};
const names:Record<string,string>={account_id:"Account",parent_account_id:"Parent account",team_id:"Team",owner_id:"Owner",
  vat_id:"VAT ID",linkedin_url:"LinkedIn URL",probability:"Probability (%)",annual_revenue_currency:"Revenue currency",consent_at:"Consent date and time"};
const addressKeys=["street","city","postal_code","region","country"];
const addresses=new Set(["billing_address","shipping_address","mailing_address"]);
const title=(key:string)=>names[key]??labelOf(key);
function localDateTime(value:unknown){
  if(!value)return "";
  const date=new Date(String(value));
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
}
const initial=(key:string,row?:Row)=>key==="consent_at"?localDateTime(row?.[key]):
  key==="do_not_contact"?String(row?.[key]??false):String(row?.[key]??"");
const code=(key:string)=>key==="country"?{pattern:"[a-zA-Z]{2}",maxLength:2,placeholder:"DE"}:
  key.endsWith("currency")?{pattern:"[a-zA-Z]{3}",maxLength:3,placeholder:"EUR"}:
  key==="language"?{pattern:"[a-z]{2,3}(-[A-Z]{2})?",maxLength:6,placeholder:"en"}:{};
const extras=(kind:Kind)=>[...more[kind],ownership];
const valueOf=(data:FormData,key:string)=>String(data.get(key)??"").trim();

export function standardPatch(kind:Kind,data:FormData,allowed:Set<string>,touched:Set<string>,original?:Row){
  const patch:Record<string,unknown>={};
  for(const key of [...primary[kind],...extras(kind).flatMap(g=>g[1])]){
    if(!allowed.has(key))continue;
    if(addresses.has(key)){
      if(!addressKeys.some(k=>touched.has(key+"."+k)))continue;
      const entries=addressKeys.map(k=>[k,valueOf(data,key+"."+k)]).filter(([,v])=>v);
      patch[key]=entries.length?Object.fromEntries(entries):null;
      continue;
    }
    if(!data.has(key)||!touched.has(key))continue;
    const value=valueOf(data,key);
    if(value===initial(key,original))continue;
    patch[key]=!value?null:integer.has(key)?Number(value):key==="do_not_contact"?value==="true":
      key==="consent_at"?new Date(value).toISOString():value;
  }
  return patch;
}

interface Props {kind:Kind;original:Row|undefined;allowed:Set<string>;required:string[];directory:boolean}
function Field({field,kind,original,required}:{field:string;kind:Kind;original:Row|undefined;required:string[]}){
  const value=initial(field,original);
  const target=targets[field];
  const requiredByType=required.includes(field);
  const mandatory=field==="name"||field==="last_name"||field==="account_id"&&kind==="deal"||field==="owner_id"&&!!original;
  const caption=<span>{title(field)}{(mandatory||requiredByType)&&<span aria-hidden="true"> *</span>}</span>;
  if(target)return <Lookup object={target} label={title(field)} name={field} value={value} required={mandatory}/>;
  if(addresses.has(field)){
    const address=original?.[field] as Record<string,string>|undefined;
    return <>{addressKeys.map(key=><label key={key} className={key==="street"?"full-field":undefined}>{labelOf(key)}
      <input aria-label={title(field)+" "+labelOf(key).toLowerCase()} name={field+"."+key} {...code(key)}
        maxLength={key==="street"?500:key==="country"?2:key==="postal_code"?20:200} defaultValue={address?.[key]}/></label>)}</>;
  }
  const input={name:field,defaultValue:value,"aria-label":title(field),required:mandatory};
  if(field==="do_not_contact")return <label>{caption}<select {...input}>
    <option value="false">No</option><option value="true">Yes</option>
  </select></label>;
  if(field==="lawful_basis")return <label>{caption}<select {...input}><option value="">Unspecified</option>
    {["consent","contract","legitimate_interest","legal_obligation"].map(v=><option key={v} value={v}>{labelOf(v)}</option>)}
  </select></label>;
  if(field==="description")return <label className="full-field">{caption}<textarea {...input} maxLength={10000}/></label>;
  const type=integer.has(field)?"number":field.endsWith("_date")?"date":field==="consent_at"?"datetime-local":
    field==="email"?"email":field==="phone"||field==="mobile"?"tel":field==="website"||field==="linkedin_url"?"url":"text";
  const decimal=field==="annual_revenue"||field==="amount";
  return <label>{caption}<input {...input} type={type} {...code(field)}
    min={integer.has(field)?0:undefined} max={field==="probability"?100:field==="employee_count"?2147483647:undefined}
    step={field==="consent_at"||integer.has(field)?1:undefined}
    {...(decimal?{inputMode:"decimal" as const,pattern:"[0-9]{1,16}([.][0-9]{1,2})?",placeholder:"0.00"}:{})}/></label>;
}

function ExtraGroup({legend,fields,props}:{legend:string;fields:string[];props:Props}){
  const [opened,setOpened]=useState(false);
  const hasRequired=fields.some(f=>props.required.includes(f));
  return <details className="extra-fields" onToggle={e=>{if(e.currentTarget.open)setOpened(true);}}>
    <summary>{legend}{hasRequired&&" *"}</summary>
    {(opened||hasRequired)&&<div className="form-grid record-fields">
      {fields.map(f=><Field key={f} field={f} {...props}/>)}
    </div>}
  </details>;
}
export function StandardFields(props:Props){
  const {kind,allowed,directory}=props;
  return <>
    <div className="form-grid record-fields">
      {primary[kind].filter(k=>allowed.has(k)).map(f=><Field key={f} field={f} {...props}/>)}
    </div>
    <div className="record-extras">{extras(kind).map(([legend,keys])=>{
      const fields=keys.filter(k=>allowed.has(k)&&(directory||!["team_id","owner_id"].includes(k)));
      return fields.length?<ExtraGroup key={legend} legend={legend} fields={fields} props={props}/>:null;
    })}</div>
  </>;
}
