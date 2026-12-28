import { allowedAction } from "../pages/record-data.js";
import { SectionNavigation } from "./SectionNavigation.js";
import { adminAccess } from "./adminAccess.js";
import { GlobalSearch } from "./GlobalSearch.js";
import { Reminders } from "./Reminders.js";
import { useAccess } from "../session.js";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import markUrl from "../../../../design/terr-app/system/assets/terr-mark.svg";
import { NavLink, useMatch } from "react-router";
import logoUrl from "../../../../design/terr-app/system/assets/terr-logo-light.svg";
import { authPost, describeError, type Me } from "../api.js";
import { initials } from "../text.js";

/**
 * Top navigation (design kit: AppTopbar). Sections appear only once they are built: no empty menu items (patterns.md).
 */
function businessSections(me:Me){
  const read=(object:string)=>allowedAction(me.permissions,object,"read");
  return [
    {to:"/",label:"Home"},
    ...(read("account")?[{to:"/accounts",label:"Accounts"}]:[]),
    ...(read("contact")?[{to:"/contacts",label:"Contacts"}]:[]),
    ...(read("deal")?[{to:"/deals",label:"Deals"}]:[]),
    ...(read("schema")?[{to:"/objects",label:"Custom records"}]:[]),
    ...(read("task")||read("activity")||allowedAction(me.permissions,"profile","update")?[{to:"/calendar",label:"Calendar"}]:[]),
    ...(read("schema")?[{to:"/reports",label:"Reports"}]:[]),
    ...(read("page")?[{to:"/pages",label:"Pages"},{to:"/apps",label:"Apps"}]:[]),
    // The handler shows the person's own requests as well as proposals they may decide.
    {to:"/approvals",label:"Approvals"},
  ];
}

function UserMenu({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const access = useAccess();
  const alternatives = access.state === "ready" ? access.session.workspaces.filter(w => w.id !== me.tenantId) : [];
  const name = me.displayName ?? me.email ?? "You";

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  async function changeSession(tenantId?: string) {
    setBusy(true);
    setError(null);
    try {
      if (tenantId) await authPost("/auth/tenant", { tenantId });
      else await authPost("/auth/logout");
      window.location.replace(tenantId ? "/" : "/sign-in");
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }

  return (
    <div className="user-menu">
      <button
        ref={button}
        type="button"
        className="avatar-button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Account: ${name}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="avatar" aria-hidden="true">
          {initials(name)}
        </span>
      </button>
      {open && (
        <div ref={menu} id={menuId} className="menu" role="group" aria-label="Account">
          <p className="menu-identity">
            <strong>{name}</strong>
            {me.email && me.email !== name ? <span>{me.email}</span> : null}
            <span>
              {me.tenantName ?? "Workspace"} · {me.role.replace(/_/g, " ")}
            </span>
          </p>
          {!adminAccess(me).workspace && <NavLink className="menu-item" to="/connections" onClick={()=>setOpen(false)}>My connections</NavLink>}
          {alternatives.map(w => (
            <button type="button" key={w.id} className="menu-item" disabled={busy} onClick={() => void changeSession(w.id)}>
              Switch to {w.name}
            </button>
          ))}
          <button type="button" className="menu-item" onClick={() => void changeSession()} disabled={busy}>
            Sign out
          </button>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function AppShell({ me, children }: { me: Me; children: ReactNode }) {
  const access = adminAccess(me);
  const admin = !!useMatch("/admin/*") && !!access.start;
  const sections = admin ? [
    ...(access.workspace ? [{to:"/admin",label:"Workspace"},{to:"/admin/members",label:"Members"}] : []),
    ...(access.access ? [{to:"/admin/access",label:"Access"},{to:"/admin/data",label:"Data"},{to:"/admin/workflows",label:"Workflows"},{to:"/admin/integrations",label:"Integrations"}] : []),
    ...(access.objects ? [{to:"/admin/objects",label:"Objects"}] : []),
    ...(access.pipelines ? [{to:"/admin/pipelines",label:"Pipelines"}] : []),
    ...(access.pages ? [{to:"/admin/apps",label:"Apps"},{to:"/admin/pages",label:"Pages"}] : []),
    ...(access.workspace ? [{to:"/admin/connections",label:"Connections"}] : []),
    ...(access.policy ? [{to:"/admin/policy",label:"AI policy"}] : []),
    ...(access.audit ? [{to:"/admin/audit",label:"Audit"}] : []),
  ] : businessSections(me);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <NavLink to="/" className="brand" aria-label={`Terr: ${me.tenantName ?? "workspace"} home`}>
          <picture>
            <source media="(max-width: 385px)" srcSet={markUrl}/>
            <img src={logoUrl} alt="" width={104} height={26} />
          </picture>
        </NavLink>
        <SectionNavigation sections={sections} admin={admin}/>
        <div className="topbar-end">
          <span className="workspace-name">{me.tenantName}</span>
          {!admin && <><GlobalSearch sections={sections} permissions={me.permissions}/>{allowedAction(me.permissions,"task","read")&&<Reminders/>}</>}
          {access.start && <NavLink className="section-link area-switch" to={admin ? "/" : access.start}>
            {admin ? "← CRM" : "Admin"}
          </NavLink>}
          <UserMenu me={me} />
        </div>
      </header>
      <main id="main" className={admin ? "page admin-page" : "page"} tabIndex={-1}>
        {admin && <p className="admin-context">Administration <span> / </span>{me.tenantName}</p>}
        {children}
      </main>
    </>
  );
}
