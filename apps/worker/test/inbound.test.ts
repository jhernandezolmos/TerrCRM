import { randomBytes } from "node:crypto";
import { expect,it } from "vitest";
import { encryptSecret } from "@terr/core";
import { inboundContext,MAX_SOURCE_BYTES } from "@terr/domain";
import { fetchSource,type GetPage,type SourceRequest } from "../src/inbound.js";

const key=randomBytes(32);
const endpoint=encryptSecret(key,JSON.stringify({url:"https://source.example.com/feed"}),inboundContext("test","feed","endpoint"));
const spec:SourceRequest={endpoint,cursor:null,settings:{format:"json",transport:"https",auth:"none",path:[],
  page:{parameter:"page",limit:"limit",size:1},schedule:"manual",basis:"non_personal"}};
const read=(page:GetPage)=>fetchSource(key,"test","feed",spec,page);

it("uses the same endpoint, accounts for bytes and aligns reordered headers",async()=>{
  const docs=['[{"id":1,"name":"Å"}]','[{"name":"B","id":2}]',"[]"];
  let remaining=MAX_SOURCE_BYTES;
  let n=0;
  const result=await read(async(url,_,budget)=>{
    expect(budget).toBe(remaining);
    expect(url.href).toBe("https://source.example.com/feed?page="+(n+1)+"&limit=1");
    const text=docs[n++]!;
    remaining-=Buffer.byteLength(text);
    return {status:200,text};
  });
  expect(result.rows).toEqual([["1","Å"],["2","B"]]);
});
it("rejects a partial snapshot at the page cap",async()=>{
  let count=0;
  await expect(read(async()=>({status:200,text:JSON.stringify([{id:++count}])}))).rejects.toMatchObject({reason:"invalid_response"});
  expect(count).toBe(5);
});
it("rejects an oversized response and type changes between pages",async()=>{
  for(const text of ['[{"id":"2"}]'," ".repeat(MAX_SOURCE_BYTES)+"[]"]){
    await expect(read(async url=>({status:200,text:url.searchParams.get("page")==="1"?'[{"id":1}]':text})))
      .rejects.toMatchObject({reason:"invalid_response"});
  }
});
