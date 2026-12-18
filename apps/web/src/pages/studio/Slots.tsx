import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { read } from "../../api.js";
import { useAccess } from "../../session.js";
import { allowedAction } from "../record-data.js";
import { Modal, PageFrame } from "./PageFrame.js";
import type { Placement, Slot } from "./types.js";

export function Slots({slot,object,record,selected}:{slot:Slot;object?:string;record?:string;selected?:string[]}){
  const access=useAccess();
  const client=useQueryClient();
  const [picked,pick]=useState<string>();
  const {data}=useQuery({queryKey:["slots",slot,object,record],
    queryFn:()=>read<{items:Placement[]}>("page.placements",{slot,object,record_id:record}),
    enabled:access.state==="ready"&&allowedAction(access.me.permissions,"page","read"),
    staleTime:30000,retry:false,
  });
  const items=data?.items;
  if(!items?.length)return null;
  if(slot==="record.sidebar"||slot==="home"){
    const views=items.map(p=><section className="panel studio-widget" key={p.id} aria-label={p.title}><h2>{p.title}</h2>
      <PageFrame title={p.title} spec={{id:p.page_id,number:p.live,placement_id:p.id,record_id:record}} compact/>
    </section>);
    return slot==="home"?<div className="studio-grid">{views}</div>:<>{views}</>;
  }
  const action=items.find(p=>p.id===picked);
  const close=(refresh=false)=>{
    pick(undefined);
    if(refresh)void client.invalidateQueries({predicate:q=>["records","detail","related","reports"].includes(String(q.queryKey[0]))});
  };
  const over=(selected?.length??0)>50;
  return <>
    {items.map(p=><button type="button" className="secondary studio-action" key={p.id} disabled={over} onClick={()=>pick(p.id)}>{p.title}</button>)}
    {over&&<span>Select up to 50 records for this action.</span>}
    {action&&<Modal side title={action.title} dismiss={()=>close()}>
      <PageFrame title={action.title} spec={{id:action.page_id,number:action.live,placement_id:action.id,record_id:record,selected_ids:selected}} onClose={close}/>
    </Modal>}
  </>;
}
