// Match the design kit's 24-unit stroke icons. Adjacent text supplies the name.
const paths = {
  video: "M3 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM15 10l7-4v12l-7-4",
  voice: "M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4",
  omy: "M10 4c1 6 2 7 8 8-6 1-7 2-8 8-1-6-2-7-8-8 6-1 7-2 8-8Zm9-2v5m-2.5-2.5h5M19 16v5m-2.5-2.5h5",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6",
  phone: "M4 3h4l2 5-3 2c1 3 4 6 7 7l2-3 5 2v4c0 1-1 2-3 1C9 19 5 15 3 6c-.5-2 0-3 1-3Z",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  date: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16",
  account: "M3 21h18M5 21V4a1 1 0 0 1 1-1h9v18m0-14h4v14M8 7h1m2 0h1m-4 4h1m2 0h1m-4 4h1m3 6v-5",
  contact: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  deal: "M3 12V4h10l8 8-9 9zM8 9a1 1 0 1 1 0-2 1 1 0 1 1 0 2",
  record: "M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4",
  plus: "M5 12h14M12 5v14",
  edit: "M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4M4 21h16",
  remove: "M3 6h18M9 6V3h6v3m3 0-1 15H7L6 6m4 5v6m4-6v6",
  folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18",
  library: "M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z",
  star: "m12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1z",
  duplicate: "M8 8h13v13H8zM16 5V3H3v13h2",
  filter: "M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM13 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  bookmark: "M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  previous: "M14 6l-6 6 6 6",
  next: "M10 6l6 6-6 6",
  task: "M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8M8 10l5 4 8-10",
  note: "M4 3h16v12l-6 6H4zM14 21v-6h6M8 8h8m-8 4h4",
  related: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 5v2",
  check: "M4 13l5 5L20 6",
  file:"M14 2H5v20h14V7zm0 0v5h5M9 12h6m-6 4h6",
  slides: "M3 4h18v12H3zM12 16v5m-4 0h8M7 12V9m5 3V7m5 5v-2",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
};
export function RecordIcon({name}:{name:keyof typeof paths}){
  return <svg className="record-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
