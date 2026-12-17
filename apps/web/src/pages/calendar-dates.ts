/** Local calendar arithmetic. Move by dates so DST days do not need to be 24 hours long. */
export function dayKey(date:Date){
  return [String(date.getFullYear()).padStart(4,"0"),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
export function localDay(value:string|null,now=new Date()){
  if(value&&/^\d{4}-\d{2}-\d{2}$/.test(value)){
    const date=new Date(value+"T12:00:00");
    if(dayKey(date)===value&&date.getFullYear()>=1000&&date.getFullYear()<=9998)return date;
  }
  return new Date(now.getFullYear(),now.getMonth(),now.getDate(),12);
}
export function plusDays(date:Date,days:number){
  return new Date(date.getFullYear(),date.getMonth(),date.getDate()+days,12);
}
export function shiftMonth(date:Date,months:number){
  const next=date.getMonth()+months;
  const last=new Date(date.getFullYear(),next+1,0).getDate();
  return new Date(date.getFullYear(),next,Math.min(date.getDate(),last),12);
}
export function rangeFor(day:Date,week:boolean){
  const first=week?day:new Date(day.getFullYear(),day.getMonth(),1,12);
  const start=plusDays(first,-((first.getDay()+6)%7));
  const monthEnd=new Date(day.getFullYear(),day.getMonth()+1,0,12);
  const count=week?7:Math.ceil((((first.getDay()+6)%7)+monthEnd.getDate())/7)*7;
  const atMidnight=(date:Date)=>new Date(date.getFullYear(),date.getMonth(),date.getDate()).toISOString();
  const end=plusDays(start,count);
  return {days:Array.from({length:count},(_,i)=>plusDays(start,i)),start:dayKey(start),end:dayKey(end),from:atMidnight(start),until:atMidnight(end)};
}
