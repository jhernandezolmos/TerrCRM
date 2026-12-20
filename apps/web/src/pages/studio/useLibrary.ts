import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, describeError, read } from "../../api.js";
import type { FolderDialog } from "./FolderEditor.js";
import type { Change, Library } from "./library.js";

export const libraryKey = ["page-library"] as const;

export function useLibrary(){
  const client=useQueryClient();
  const result=useQuery({queryKey:libraryKey,queryFn:()=>read<Library>("page.library"),
    gcTime:0,staleTime:0,refetchOnWindowFocus:false});
  const [dialog,open]=useState<FolderDialog>();
  const [busy,working]=useState(false);
  const [problem,report]=useState("");
  const [message,tell]=useState("");
  function edit(next?:FolderDialog) {
    if(busy)return;
    open(next);report("");tell("");
  }
  async function save(change:Change) {
    if(!result.data||busy)return;
    working(true);report("");tell("");
    try {
      const library=await read<Library>("page.organize",{version:result.data.version,change});
      await client.cancelQueries({queryKey:libraryKey});
      client.setQueryData(libraryKey,library);
      open(undefined);
      const feedback={
        create_folder:"Folder created.", rename_folder:"Folder renamed.", remove_folder:"Folder removed. Items kept.",
        move:"Moved successfully.", favorite:change.kind==="favorite"&&change.on?"Added to favorites.":"Removed from favorites.",
      };
      tell(feedback[change.kind]);
      return library;
    } catch (e) {
      if(e instanceof ApiError&&(e.kind==="conflict"||e.kind==="not_found")){
        open(undefined);
        await Promise.all([result.refetch(),client.invalidateQueries({queryKey:["pages"]})]);
        report("Your library changed. Check the refreshed items and try again.");
      } else {
        report(e instanceof ApiError&&e.kind==="validation"&&e.message!=="invalid input"?e.message:describeError(e));
      }
    } finally {working(false);}
  }
  return {result,dialog,busy,problem,message,edit,save};
}
