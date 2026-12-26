import { labelOf } from "../record-data.js";
import type { Kind, PageRow } from "./types.js";

export function SymbolIcon({kind="page"}:{kind?:Kind|"upload"|"connect"}){
  return <svg className="studio-symbol" aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {kind==="upload"?<path d="M12 16V4m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>:
      kind==="connect"?<><ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 4 16 4 16 0v-13M4 12c0 4 16 4 16 0"/></>:
      kind==="widget"?<><rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 9h18M14 9v12"/></>:
      kind==="app"?<><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><path d="M17.25 14v6.5M14 17.25h6.5"/></>:
      kind==="action"?<path d="m13 2-9 12h7l-1 8 10-13h-8l1-7Z"/>:
      <><rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 8h18M7 12.5h10M7 16h6"/></>}
  </svg>;
}

export function Badge({row}:{row:Pick<PageRow,"status"|"live"|"number">}){
  return <span className="studio-badges"><span className={"studio-badge "+row.status}>{labelOf(row.status)}</span>
    {row.live&&row.number!==row.live&&<span className="studio-badge">Draft v{row.number}</span>}</span>;
}
