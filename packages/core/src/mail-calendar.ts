/** A one-time personal read. Provider tokens never enter command responses or the browser. */
export type MailProvider="google"|"microsoft";
export interface PersonalSource {tenantId:string;userId:string;provider:MailProvider}
export interface FeedRequest {mail:boolean;calendar:boolean}
export interface MailHeader {subject:string;from:string;received:string}
export interface Appointment {subject:string;start:string;end:string;allDay:boolean}
export interface PersonalFeed {mail:MailHeader[];calendar:Appointment[]}
export interface MailCalendarService {
  enabled(tenantId:string,provider:MailProvider):boolean;
  begin(source:PersonalSource,request:FeedRequest):{url:string;state:string};
  receive(provider:MailProvider,state:string,code:string):boolean;
  finish(source:PersonalSource,state:string):Promise<PersonalFeed>;
  sample(provider:MailProvider):Promise<PersonalFeed>;
}
