import { NavLink } from "react-router";
import { allowedAction } from "./record-data.js";

const lists = [
  { to: "/calendar/tasks", label: "Tasks", type: "task", action: "New task" },
  { to: "/calendar/notes", label: "Notes", type: "note", action: "New note" },
  { to: "/calendar/calls", label: "Calls", type: "call", action: "Log call" },
  { to: "/calendar/meetings", label: "Meetings", type: "meeting", action: "Log meeting" },
] as const;

export function workLists(permissions: readonly string[]) {
  return lists.filter(list => allowedAction(permissions, list.type === "task" ? "task" : "activity", "read"));
}

export function WorkNavigation({ permissions }: { permissions: readonly string[] }) {
  const links = workLists(permissions);
  if (!links.length) return null;
  return <nav className="work-views" aria-label="Work views">
    <NavLink end to="/calendar">Calendar</NavLink>
    {links.map(link => <NavLink key={link.to} to={link.to}>{link.label}</NavLink>)}
  </nav>;
}
