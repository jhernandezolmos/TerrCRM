import { defineCommand,TerrError,type CommandContext,type CommandDefinition,type MailProvider } from "@terr/core";
import { z } from "zod";

const provider=z.enum(["google","microsoft"]);
const base={objectType:"profile",kind:"read",humanOnly:true,rbacAction:"update",defaultPolicy:"auto"} as const;

function connection({actor,services}:CommandContext,provider:MailProvider){
  const service=services?.mailCalendar;
  if(!actor.userId||!service?.enabled(actor.tenantId,provider))throw new TerrError("forbidden","live access is off for this workspace");
  return {service,source:{provider,userId:actor.userId,tenantId:actor.tenantId}};
}

export function mailCalendarCommands():CommandDefinition[]{
  const status=defineCommand({
    ...base,name:"mail_calendar.status",input:z.object({}).strict(),
    handler:async({actor,services})=>({providers:provider.options.map(provider=>({
      provider,enabled:!!services?.mailCalendar?.enabled(actor.tenantId,provider)
    }))})
  });
  const sample=defineCommand({
    ...base,name:"mail_calendar.sample",input:z.object({provider}).strict(),
    handler:async({services},i)=>{
      if(!services?.mailCalendar)throw new TerrError("validation_failed","sample unavailable");
      return services.mailCalendar.sample(i.provider);
    }
  });
  const begin=defineCommand({
    ...base,name:"mail_calendar.begin",input:z.object({provider,mail:z.boolean(),calendar:z.boolean()}).strict()
      .refine(i=>i.mail||i.calendar,"choose at least one source"),
    handler:async(ctx,i)=>{
      const {service,source}=connection(ctx,i.provider);
      return service.begin(source,{mail:i.mail,calendar:i.calendar});
    }
  });
  const finish=defineCommand({
    ...base,name:"mail_calendar.finish",auditRead:true,
    input:z.object({provider,state:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict(),
    auditInput:({provider})=>({provider}),
    auditResult:(feed:{mail:unknown[];calendar:unknown[]})=>({messages:feed.mail.length,appointments:feed.calendar.length}),
    handler:async(ctx,i)=>{
      const {service,source}=connection(ctx,i.provider);
      return service.finish(source,i.state);
    }
  });
  return [status,sample,begin,finish];
}
