import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { describeError } from "../../api.js";
import { Loading } from "../../ui/states.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { FolderEditor } from "./FolderEditor.js";
import { FolderList } from "./FolderList.js";
import { SavedHtml } from "./HtmlSource.js";
import { LibraryItem, type StudioMode } from "./LibraryItem.js";
import { empty, filters, libraryRows, organize, type Change, type Filters } from "./library.js";
import { useLibrary } from "./useLibrary.js";
import type { PageRow } from "./types.js";
import "./library.css";

type Props={items:PageRow[];studio?:StudioMode;createAt?:string};
export function PageLibrary({items,studio,createAt}:Props) {
  const {result,busy,problem,message,dialog,edit,save}=useLibrary();
  const location=useLocation();
  const navigate=useNavigate();
  const [filter,update]=useState<Filters>(()=>location.state?.pageFilters??filters);
  const [expanded,expand]=useState(false);
  const [source,view]=useState<string>();
  const [selection,select]=useState<string[]>();
  if(result.isPending)return <Loading label="Loading your library…"/>;
  const library=result.data??empty;
  const rows=libraryRows(items,!!studio);
  const all=studio?"All items":"All pages";
  const active=library.folders.find(f=>f.id===filter.view);
  const current=active?.id??(filter.view==="favorites"||filter.view==="unfiled"?filter.view:"all");
  const heading=active?.name??(current==="favorites"?"Favorites":current==="unfiled"?"Unfiled":all);
  const {counts,matches,favorites,filed}=organize(rows,library,{...filter,view:current});
  const filtered=!!filter.search.trim()||filter.kind!=="all"||filter.status!=="all";
  const selected=matches.filter(item=>selection?.includes(item.id)).map(p=>p.id);
  const disabled=busy||!result.data||result.isError;
  function change(next:Partial<Filters>) {
    const value={...filter,...next};
    update(value);
    // Keep the folder, order and filters on Back without putting searches or private names in the URL.
    if(next.search===undefined||!next.search)void navigate(location.pathname+location.search,{replace:true,preventScrollReset:true,
      state:{...location.state,pageFilters:{...value,search:""}}});
    select(undefined);
  }
  function move(ids:string[]) {
    const single=ids.length===1?matches.find(p=>p.id===ids[0]):undefined;
    edit({kind:"move",items:ids,current:single?filed.get(single.id)?.id:undefined,title:single?.title});
  }
  async function apply(op:Change) {
    const next=await save(op);
    if(!next)return;
    if(op.kind==="remove_folder")change({view:"all"});
    if(op.kind==="create_folder")change({...filters,view:next.folders.at(-1)!.id});
    if(op.kind==="move")change({...filters,view:op.folder??"unfiled"});
  }
  return <section className="page-library" aria-label={studio?"Studio library":"Published pages"}>
    <FolderList active={current} counts={counts} folders={library.folders} all={all} disabled={disabled}
      choose={view=>change({...filters,view,order:filter.order})} create={()=>edit({kind:"new"})}/>
    <div className="library-content">
      <div className="studio-heading">
        <h2>{heading} <small>{matches.length}</small></h2>
        <div className="studio-actions">
          {active&&<>
            <button type="button" className="quiet" disabled={disabled} onClick={()=>edit({kind:"rename",folder:active})}>Rename folder</button>
            <button type="button" className="quiet" disabled={disabled} onClick={()=>edit({kind:"remove",folder:active})}>Remove folder</button>
          </>}
          {matches.length>0&&<button type="button" className="secondary" disabled={disabled} onClick={()=>select(selection?undefined:[])}>
            {selection?"Cancel selection":"Select items"}</button>}
        </div>
      </div>
      {!!rows.length&&<div className="library-filters">
        <input type="search" aria-label={studio?"Find an item":"Find a page"} placeholder={studio?"Find an item":"Find a page"}
          value={filter.search} onChange={e=>change({search:e.target.value})}/>
        <button type="button" className="secondary library-filter-toggle" aria-expanded={expanded} aria-controls="page-options"
          onClick={()=>expand(!expanded)}><RecordIcon name="filter"/>Filters{filter.status!=="all"||filter.kind!=="all"||filter.order!=="recent"?" •":""}</button>
        <div className="library-options" id="page-options" data-expanded={expanded}>
        {studio&&<>
          <select aria-label="Filter by kind" value={filter.kind} onChange={e=>change({kind:e.target.value})}>
            <option value="all">All kinds</option><option value="page">Pages</option>
            <option value="app">Apps</option><option value="widget">Widgets</option><option value="action">Actions</option>
          </select>
          <select aria-label="Filter by status" value={filter.status} onChange={e=>change({status:e.target.value})}>
            <option value="all">All statuses</option><option value="draft">Drafts</option>
            <option value="published">Published</option><option value="disabled">Disabled</option>
          </select>
        </>}
        <select aria-label="Sort items" value={filter.order} onChange={e=>change({order:e.target.value})}>
          <option value="recent">Recently updated</option><option value="oldest">Oldest update</option><option value="title">Title A–Z</option>
        </select>
        </div>
      </div>}
      {selection&&matches.length>0&&<div className="studio-heading library-selection">
        <label><input type="checkbox" checked={selected.length===matches.length} disabled={matches.length>200}
          onChange={e=>select(e.target.checked?matches.map(p=>p.id):[])}/>Select all</label>
        <span>{selected.length} selected</span>
        {selected.length>200&&<span role="alert">Move up to 200 at a time.</span>}
        <button type="button" className="secondary" disabled={disabled||!selected.length||selected.length>200}
          onClick={()=>move(selected)}><RecordIcon name="folder"/>Move selected</button>
      </div>}
      {result.isError&&<div role="alert" className="studio-error">Folders unavailable. {describeError(result.error)}
        <button type="button" className="secondary" onClick={()=>void result.refetch()}>Retry</button></div>}
      {!dialog&&problem&&<div role="alert" className="studio-error">{problem}</div>}
      <span className="visually-hidden" role="status">{message}</span>
      {matches.length>0?<div className={studio?"panel library-list":"library-grid"}>
        {matches.map(p=>{
          const folder=filed.get(p.id);
          const favorite=favorites.has(p.id);
          const checked=selected.includes(p.id);
          return <LibraryItem key={p.id} page={p} studio={studio} folder={folder?.name} favorite={favorite}
            disabled={disabled} selecting={!!selection} checked={checked}
            toggle={()=>void apply({kind:"favorite",id:p.id,on:!favorite})}
            select={()=>select(checked?selected.filter(id=>id!==p.id):[...selected,p.id])}
            move={()=>move([p.id])} html={()=>view(p.id)}/>;
        })}
      </div>:<div className="studio-empty panel">
        {filtered?<><h3>No matching items</h3>
          <p>Try a different title, address, description or folder.</p>
          <button type="button" className="secondary" onClick={()=>change({...filters,view:current})}>Clear filters</button></>
          :current!=="all"?<>
            <h3>{current==="favorites"?"No favorites here yet":current==="unfiled"?"No unfiled items":"This folder is empty here"}</h3>
            <p>{current==="favorites"?"Use the star beside an item to add it to Favorites.":
              "Use Move to folder beside an item, or select several items to move them together."}</p>
            <button type="button" className="secondary" onClick={()=>change({view:"all"})}>{all}</button>
          </>:<>
            <h3>{studio?"Your first draft will appear here":"No published pages yet"}</h3>
            <p>{createAt?"Start with a template or a blank page. You can also upload HTML.":
              studio?"Items you can manage will appear here.":"Pages appear here when someone shares them with you."}</p>
            {createAt&&<Link className="secondary" to={createAt+"/new?template=blank"}>Build a blank page</Link>}
          </>}
      </div>}
    </div>
    {dialog&&<FolderEditor dialog={dialog} folders={library.folders} problem={problem} busy={busy}
      close={()=>edit()} save={op=>void apply(op)}/>}
    {source&&<SavedHtml id={source} published={!studio} close={()=>view(undefined)}/>}
  </section>;
}
