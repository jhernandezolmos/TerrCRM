export type Kind="page"|"app"|"widget"|"action";
export type Slot="home"|"record.sidebar"|"record.header"|"list.toolbar";
export type Scope="page"|"user"|"record";
export type Manifest={kind:Kind;description:string;objects:string[];slots:Slot[];reads:string[];writes:string[];storage:Record<Scope,boolean>;connections?:string[]};
export type AppConnection={id:string;api_name:string;label:string;host:string;preview:boolean;enabled:boolean;version:number;base_url?:string;auth?:"none"|"bearer"|"header";header_name?:string|null;
  requests:{name:string;path?:string;values:Record<string,"id"|"number"|"date"|"text">}[]};
export type AppConnections={available:boolean;admin:boolean;items:AppConnection[]};
export type Kit={slots:Record<Kind,Slot[]>;limits:Record<Kind,number>;reads:string[];writes:string[];classes:string;bridge:string[];format:string;modules:string;binding:string};
export type PageRow={id:string;kind:Kind;title:string;live_title?:string;live_description?:string;description:string;slug:string;manager:boolean;live:number|null;version:number|null;number:number;updated_at:string;status:"draft"|"published"|"disabled";size_bytes:number;
  mine:boolean;owner_name:string|null;audience:"people"|"everyone";submitted:number|null;submitted_at:string|null;review_note:string|null};
export type PageList={items:PageRow[];permissions:Record<"create"|"update"|"approve"|"share"|"admin"|"delete",boolean>};
export type Revision={number:number;sha256:string;summary:string;size_bytes:number;title:string;created_at:string;released:boolean;assisted:boolean};
export type PageDetail=Omit<PageRow,"description"|"updated_at"|"mine"|"owner_name"|"submitted_at">&{
  manifest:Manifest;html:string;history:Revision[];latest:number;sha256:string;summary:string;published_manifest:Manifest|null;warnings:string[];
};
export type Placement={id:string;page_id:string;slot:Slot;object_type:string|null;record_type_id:string|null;position:number;title:string;kind:Kind;live:number};
export type FrameSpec={id:string;preview?:boolean;number?:number;placement_id?:string;record_id?:string;object?:string;slot?:Slot;selected_ids?:string[]};
export type Context={kind:Kind;object?:string;recordId?:string;selectedIds?:string[];slot?:Slot};
export type TreeNode=string|{tag:string;attrs:Record<string,string>;children:TreeNode[]};
export type PageScript={code:string;module:boolean;name:string;lazy:boolean};
export type Payload={
  tree:{children:TreeNode[];styles:string[];scripts:PageScript[];body:Record<string,string>};
  context:Context;viewer:{displayName:string;locale:string;timezone:string};manifest:Manifest;preview:boolean;number:number;
};
export const labels:Record<Slot,string>={home:"Home","record.sidebar":"Record sidebar","record.header":"Record header","list.toolbar":"List toolbar"};
export function readCommand(object:string,record=false) {
  return (["account","contact","deal","activity","task"].includes(object)?object:"record")+(record?".get":".list");
}
export const addressOf=(p:{kind:Kind;slug:string})=>(p.kind==="app"?"/apps/":"/p/")+p.slug;
