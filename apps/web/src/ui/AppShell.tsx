import { adminAccess } from "./adminAccess.js";
import { GlobalSearch } from "../pages/Lookup.js";
import { Reminders } from "./Reminders.js";
import { useAccess } from "../session.js";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import markUrl from "../../../../design/terr-app/system/assets/terr-mark.svg";
import { NavLink, useLocation, useMatch } from "react-router";
import logoUrl from "../../../../design/terr-app/system/assets/terr-logo-light.svg";
import { authPost, describeError, type Me } from "../api.js";
import { initials } from "../text.js";

/**
 * Top navigation (design kit: AppTopbar). Sections appear only once they are built: no empty menu items (patterns.md).
 */
const SECTIONS: { to: string; label: string }[] = [{ to: "/", label: "Home" },
  { to: "/accounts", label: "Accounts" }, { to: "/contacts", label: "Contacts" },
  { to: "/deals", label: "Deals" }, { to: "/objects", label: "Custom records" },
  { to: "/calendar", label: "Calendar" }, { to: "/reports", label: "Reports" }, { to: "/approvals", label: "Approvals" },

];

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
  const navigation=useRef<HTMLElement>(null);
  const {pathname}=useLocation();
  useEffect(()=>{
    const nav=navigation.current;
    const item=nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if(!nav||!item)return;
    const reveal=()=>{
      if(nav.scrollWidth<=nav.clientWidth)return;
      const strip=nav.getBoundingClientRect();
      const rect=item.getBoundingClientRect();
      if(rect.left<strip.left||rect.right>strip.right)nav.scrollLeft+=rect.left-strip.left-(strip.width-rect.width)/2;
    };
    const observer=new ResizeObserver(reveal);
    observer.observe(nav);
    reveal();
    return ()=>observer.disconnect();
  },[pathname]);
  const sections = admin ? [
    ...(access.workspace ? [{to:"/admin",label:"Workspace"},{to:"/admin/members",label:"Members"}] : []),
    ...(access.access ? [{to:"/admin/access",label:"Access"},{to:"/admin/data",label:"Data"}] : []),
    ...(access.objects ? [{to:"/admin/objects",label:"Objects"}] : []),
    ...(access.pipelines ? [{to:"/admin/pipelines",label:"Pipelines"}] : []),
    ...(access.workspace ? [{to:"/admin/connections",label:"Connections"}] : []),
    ...(access.policy ? [{to:"/admin/policy",label:"AI policy"}] : []),
    ...(access.audit ? [{to:"/admin/audit",label:"Audit"}] : []),
  ] : SECTIONS;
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
        <nav ref={navigation} aria-label={admin ? "Administration" : "Workspace sections"} className="sections">
          {sections.map((s) => (
            <NavLink key={s.to} to={s.to} end={s.to === "/" || s.to === "/admin"} className="section-link">
              {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-end">
          <span className="workspace-name">{me.tenantName}</span>
          {!admin && <><GlobalSearch/><Reminders /></>}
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
