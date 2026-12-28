import { describe, expect, it } from "vitest";
import { duplicateDraft, filters, libraryRows, organize, type Filters, type Library } from "../src/pages/studio/library.js";
import { uniqueDraft } from "../src/pages/studio/catalog.js";
import { starters } from "../src/pages/studio/design.js";
import type { PageRow } from "../src/pages/studio/types.js";

const page:PageRow={
  id:"a",kind:"page",title:"New title",description:"Internal plan",live_title:"Guide 10",live_description:"Everyone",
  manager:true,number:2,live:1,version:3,status:"published",slug:"ten",updated_at:"2026-01-15",size_bytes:150,mine:true,owner_name:"Owner",audience:"people",submitted:null,submitted_at:null,review_note:null,
};
const rows:PageRow[]=[
  page,
  {...page,id:"b",slug:"two",live_title:"Guide 2",title:"Guide 2",manager:false,number:1},
  {...page,id:"c",slug:"disabled",title:"Paused",status:"disabled",number:1},
  {...page,id:"d",slug:"banner",kind:"widget",status:"draft",title:"Banner",live:null},
  {...page,id:"e",slug:"action",kind:"action",title:"Run",number:1},
];
const library:Library={version:3,favorites:["a","b","d","gone"],folders:[{id:"f",name:"Reference",items:["a","c","d","gone"]}]};
const select=(input:PageRow[],f:Partial<Filters>)=>organize(input,library,{...filters,...f}).matches.map(p=>p.id);

describe("personal page libraries",()=>{
  it("uses only the published page names and descriptions when searching, sorting and counting in Pages",()=>{
    const live=libraryRows(rows,false);
    expect(live.map(p=>p.title)).toEqual(["Guide 10","Guide 2"]);
    expect(select(live,{search:"internal"})).toEqual([]);
    expect(select(live,{search:"EVERYONE"})).toEqual(["a","b"]);
    expect(select(live,{order:"title"})).toEqual(["b","a"]);
    expect(select(live,{order:"oldest"})).toEqual(["b","a"]);
    const {counts}=organize(live,library,filters);
    expect(Object.fromEntries(counts)).toEqual({all:2,favorites:2,unfiled:1,f:1});
  });
  it("combines folder, status, type and search, including unpublished edits and ignoring items outside Studio",()=>{
    const studio=libraryRows(rows,true);
    expect(select(studio,{view:"favorites",status:"draft"})).toEqual(["a","d"]);
    expect(select(studio,{status:"published"})).toEqual(["a","e"]);
    expect(select(studio,{view:"unfiled",kind:"action"})).toEqual(["e"]);
    expect(select(studio,{view:"f",status:"disabled",search:"RefERence"})).toEqual(["c"]);
    expect(select(studio,{kind:"widget",search:"banner"})).toEqual(["d"]);
    expect(select(studio,{search:"internal",kind:"page"})).toEqual(["a","c"]);
  });
  it("duplicates just the draft fields under a valid separate address",()=>{
    const full={...starters.sales,title:"A".repeat(120),slug:"a".repeat(80),id:"a",history:[1,2],live:2,shared:true};
    const copy=duplicateDraft(full);
    expect(Object.keys(copy).sort()).toEqual(["html","manifest","slug","title"]);
    expect(copy.title).toHaveLength(120);
    expect(copy.slug).toHaveLength(80);
    expect(uniqueDraft(copy,[copy.slug]).slug).toBe("copy-of-"+"a".repeat(70)+"-2");
    expect(copy.html).toBe(full.html);
  });
});
