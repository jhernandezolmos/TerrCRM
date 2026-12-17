import { createHash } from "node:crypto";
import { describe,expect,it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createMailCalendar } from "../src/mail-calendar.js";
import { buildServer } from "../src/server.js";

const env={
  TERR_PUBLIC_URL:"https://crm.example.test",
  TERR_GOOGLE_CLIENT_ID:"test-google",TERR_GOOGLE_CLIENT_SECRET:"test-only",TERR_GOOGLE_WORKSPACES:"workspace, second",
  TERR_MICROSOFT_CLIENT_ID:"test-graph",TERR_MICROSOFT_CLIENT_SECRET:"test-only",TERR_MICROSOFT_WORKSPACES:"workspace"
};
const config=loadConfig(env);
const google={provider:"google",userId:"person",tenantId:"workspace"} as const;
const microsoft={...google,provider:"microsoft"} as const;
const both={mail:true,calendar:true};
const now=Date.parse("2026-03-01T10:00:00Z");
const noRequest:typeof fetch=async()=>{throw new Error("unexpected network request");};
const reply=(body:unknown)=>new Response(JSON.stringify(body));
function fixture(data:(url:URL)=>unknown){
  const calls:{url:URL;options:RequestInit}[]=[];
  const request:typeof fetch=async(input,options={})=>{
    const url=new URL(String(input));
    calls.push({url,options});
    return reply(url.pathname.endsWith("/token")?{token_type:"Bearer",access_token:"test-only-token"}:data(url));
  };
  return {service:createMailCalendar(config,request,()=>now),calls};
}

describe("personal mail and calendar",()=>{
  it("uses the same decoders offline and fails closed without an HTTPS origin, credentials or workspace opt-in",async()=>{
    for(const settings of [{},{...env,TERR_PUBLIC_URL:"http://crm.example.test"},{...env,TERR_GOOGLE_WORKSPACES:"workspaces"},{...env,TERR_GOOGLE_CLIENT_SECRET:""}]){
      const service=createMailCalendar(loadConfig(settings),noRequest,()=>now);
      expect(service.enabled("workspace","google")).toBe(false);
      expect(()=>service.begin(google,both)).toThrow();
      const sample=await service.sample("google");
      expect(sample.mail).toHaveLength(2);
      expect(sample.calendar).toHaveLength(1);
      expect(await service.sample("microsoft")).toEqual(sample);
    }
    const enabled=createMailCalendar(config,noRequest);
    expect(enabled.enabled("second","google")).toBe(true);
    expect(enabled.enabled("second","microsoft")).toBe(false);
    expect(()=>enabled.begin(google,{mail:false,calendar:false})).toThrow();
  });

  it("binds state to the person, workspace, provider and short-lived authorization and handles a denial",async()=>{
    let time=now;
    const service=createMailCalendar(config,noRequest,()=>time);
    const start=()=>service.begin(google,both).state;
    const old=start(),fresh=start();
    expect(service.receive("google",old,"test")).toBe(false);
    expect(service.receive("microsoft",fresh,"test")).toBe(false);
    await expect(service.finish(google,fresh)).rejects.toMatchObject({code:"forbidden"});
    expect(service.receive("google",fresh,"test")).toBe(true);
    for(const wrong of [{...google,userId:"other"},{...google,tenantId:"second"},microsoft]){
      await expect(service.finish(wrong,fresh)).rejects.toMatchObject({code:"forbidden"});
    }
    time+=120_001;
    await expect(service.finish(google,fresh)).rejects.toMatchObject({code:"forbidden"});
    const expired=start();time+=600_001;
    expect(service.receive("google",expired,"test")).toBe(false);
    const denied=start();
    expect(service.receive("google",denied,"")).toBe(false);
    expect(service.receive("google",denied,"test")).toBe(false);
  });

  it("accepts a return once, strips provider parameters and uses PKCE and Gmail metadata only",async()=>{
    const {service,calls}=fixture(url=>url.pathname.endsWith("/messages")?{messages:[{id:"abc"}]}:{
      internalDate:String(now),payload:{headers:[{name:"SUBJECT",value:" Test message "},{name:"From",value:"test@example.test"}],body:"ignored"}
    });
    const server=await buildServer({config,services:{mailCalendar:service}});
    try{
      const {url,state}=service.begin(google,{mail:true,calendar:false});
      const auth=new URL(url);
      expect(auth.origin).toBe("https://accounts.google.com");
      expect(auth.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.metadata");
      expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
      expect(auth.searchParams.get("state")).toBe(state);
      const callback=()=>server.inject({method:"GET",url:"/connections/return/google?state="+state+"&code=only-a-test"});
      const res=await callback();
      expect(res.statusCode).toBe(303);
      expect(res.headers.location).toBe("/mail-calendar#ready-google");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect((await callback()).headers.location).toBe("/mail-calendar#declined-google");
      expect(calls).toHaveLength(0);
      const result=await service.finish(google,state);
      expect(result).toEqual({calendar:[],mail:[{subject:"Test message",from:"test@example.test",received:new Date(now).toISOString()}]});
      expect(calls).toHaveLength(3);
      expect(calls[0]!.url.href).toBe("https://oauth2.googleapis.com/token");
      const form=calls[0]!.options.body as URLSearchParams;
      expect(form.get("redirect_uri")).toBe(env.TERR_PUBLIC_URL+"/connections/return/google");
      expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(auth.searchParams.get("code_challenge"));
      expect(calls[1]!.url.searchParams.get("labelIds")).toBe("INBOX");
      expect(calls[2]!.url.searchParams.get("format")).toBe("metadata");
      expect(calls[2]!.url.searchParams.getAll("metadataHeaders")).toEqual(["Subject","From"]);
      for(const call of calls){
        expect(call.options.redirect).toBe("error");
        expect(call.options.credentials).toBe("omit");
      }
      await expect(service.finish(google,state)).rejects.toMatchObject({code:"forbidden"});
    }finally{await server.close();}
  });

  it("limits the Google Calendar window and keeps all-day dates separate from instants",async()=>{
    const {service,calls}=fixture(()=>({items:[
      {summary:"All day",start:{date:"2026-03-02"},end:{date:"2026-03-03"}},
      {summary:"Ignore",status:"cancelled",start:{},end:{}}
    ]}));
    const {url,state}=service.begin(google,{mail:false,calendar:true});
    expect(new URL(url).searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events.readonly");
    service.receive("google",state,"test");
    expect(await service.finish(google,state)).toEqual({mail:[],calendar:[{subject:"All day",start:"2026-03-02",end:"2026-03-03",allDay:true}]});
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url.searchParams.get("timeMax")).toBe("2026-03-08T10:00:00.000Z");
  });

  it("requests only selected basic Graph permissions, normalizes UTC and drops private fields",async()=>{
    const graphTime=(hour:string)=>({dateTime:"2026-03-01T"+hour+":00:00.0000000",timeZone:"UTC"});
    const {service,calls}=fixture(u=>u.pathname.endsWith("/messages")?{
      value:[{subject:"Test",from:{emailAddress:{address:"tester@example.test"}},receivedDateTime:new Date(now).toISOString(),body:"must be ignored"}]
    }:{value:[{subject:"Training",start:graphTime("11"),end:graphTime("12"),isAllDay:false,attendees:["ignored"]}]});
    const single=service.begin(microsoft,{mail:false,calendar:true});
    expect(new URL(single.url).searchParams.get("scope")).toBe("https://graph.microsoft.com/Calendars.ReadBasic");
    const {url,state}=service.begin(microsoft,both);
    expect(new URL(url).searchParams.get("scope")).toBe("https://graph.microsoft.com/Mail.ReadBasic https://graph.microsoft.com/Calendars.ReadBasic");
    service.receive("microsoft",state,"test");
    const result=await service.finish(microsoft,state);
    expect(result.mail).toEqual([{subject:"Test",from:"tester@example.test",received:new Date(now).toISOString()}]);
    expect(result.calendar).toEqual([{subject:"Training",start:"2026-03-01T11:00:00.000Z",end:"2026-03-01T12:00:00.000Z",allDay:false}]);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url.href).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    for(const call of calls.slice(1)){
      expect(call.url.origin).toBe("https://graph.microsoft.com");
      expect(call.options.method).toBe("GET");
      expect(call.url.searchParams.get("$select")).not.toMatch(/body|attendees|attachments/);
    }
  });

  it("rejects oversized or malformed responses, masks upstream errors and consumes even failed reads",async()=>{
    for(const bad of [()=>new Response("private response",{status:400}),()=>reply({value:"private response"}),()=>reply("x".repeat(1_048_576))]){
      const service=createMailCalendar(config,async()=>bad());
      const {state}=service.begin(google,both);
      service.receive("google",state,"test");
      await expect(service.finish(google,state)).rejects.toMatchObject({code:"validation_failed",message:expect.not.stringContaining("private response")});
      await expect(service.finish(google,state)).rejects.toMatchObject({code:"forbidden"});
    }
  });
});
