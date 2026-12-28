import { Pages, Published, Studio } from "./pages/studio/Pages.js";
import { Connections as AppConnections } from "./pages/studio/Connections.js";
import { Apps, ManageApps, OpenApp } from "./pages/studio/Apps.js";
import { adminAccess } from "./ui/adminAccess.js";
import { Integrations } from "./pages/Integrations.js";
import { AdminWorkflows } from "./pages/workflows/Workflows.js";
import { AdminData } from "./pages/AdminData.js";
import { AdminPipelines } from "./pages/AdminPipelines.js";
import { MailCalendar } from "./pages/MailCalendar.js";
import { Calendar } from "./pages/Calendar.js";
import { WorkList } from "./pages/WorkList.js";
import { WorkItem } from "./pages/WorkItem.js";
import { AdminAudit } from "./pages/AdminAudit.js";
import { AdminPolicy } from "./pages/AdminPolicy.js";
import { AdminAccess } from "./pages/AdminAccess.js";
import { AdminObjects } from "./pages/AdminObjects.js";
import { WorkspaceSettings, Members } from "./pages/Admin.js";
import { Connections } from "./pages/Connections.js";
import { Approvals } from "./pages/Approvals.js";
import { Records, Objects } from "./pages/Records.js";
import { createBrowserRouter, Navigate, Outlet, useLocation, useRouteError, type RouteObject } from "react-router";
import { useAccess } from "./session.js";
import { AppShell } from "./ui/AppShell.js";
import { ErrorState, Loading } from "./ui/states.js";
import { PresentationPage } from "./pages/presentations/Presentation.js";
import { Reports } from "./pages/Reports.js";
import { HomePage } from "./pages/Home.js";
import { NotFoundPage } from "./pages/NotFound.js";
import { SignInPage } from "./pages/SignIn.js";

/** Only signed-in people with a workspace get past here; everyone else goes to sign-in, keeping where they were going. */
function RequireWorkspace() {
  const access = useAccess();
  const location = useLocation();
  if (access.state === "loading") return <Loading label="Opening your workspace…" />;
  if (access.state === "error") return <ErrorState error={access.error} title="Terr didn't open" action={<button className="button" onClick={() => window.location.reload()}>Try again</button>} />;
  if (access.state !== "ready") {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={next === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}`} replace />;
  }
  return (
    <AppShell me={access.me}>
      <Outlet />
    </AppShell>
  );
}

function AdminSection({ section }: { section: "workspace" | "integrations" | "workflows" | "data" | "audit" | "policy" | "access" | "members" | "connections" | "objects" | "pipelines" | "legacy" }) {
  const access = useAccess();
  if (access.state !== "ready") return <Loading/>;
  const rights = adminAccess(access.me);
  if (section === "legacy") return rights.workspace ? <Navigate replace to="/admin/connections"/> : <Connections/>;
  if (section === "policy") return rights.policy ? <AdminPolicy/> : <NotFoundPage/>;
  if (section === "audit") return rights.audit ? <AdminAudit/> : <NotFoundPage/>;
  if (section === "integrations") return rights.access ? <Integrations user={access.me.userId}/> : <NotFoundPage/>;
  if (section === "workflows") return rights.access ? <AdminWorkflows user={access.me.userId}/> : <NotFoundPage/>;
  if (section === "data") return rights.access ? <AdminData/> : <NotFoundPage/>;
  if (section === "access") return rights.access ? <AdminAccess/> : <NotFoundPage/>;
  if (section === "pipelines") return rights.pipelines ? <AdminPipelines/> : <NotFoundPage/>;
  if (section === "objects") return rights.objects ? <AdminObjects/> : <NotFoundPage/>;
  if (!rights.workspace) return section === "workspace" && rights.start ? <Navigate replace to={rights.start}/> : <NotFoundPage/>;
  if (section === "connections") return <Connections admin/>;
  return section === "members" ? <Members/> : <WorkspaceSettings/>;
}

function RouteError() {
  const error = useRouteError();
  return (
    <main className="page">
      <ErrorState error={error} title="This page failed" action={<a className="button" href="/">Go to the start page</a>} />
    </main>
  );
}

export const routes: RouteObject[] = [
  { path: "/accept-invite", element: <SignInPage />, errorElement: <RouteError /> },
  { path: "/sign-in", element: <SignInPage />, errorElement: <RouteError /> },
  {
    element: <RequireWorkspace />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "pages", element: <Pages /> },
      { path: "pages/studio/:item?", element: <Studio /> },
      { path: "admin/pages/:item?", element: <Studio admin /> },
      { path: "apps", element: <Apps /> },
      { path: "apps/:slug", element: <OpenApp /> },
      { path: "admin/apps/connections", element: <AppConnections /> },
      { path: "admin/apps", element: <ManageApps /> },
      { path: "p/:slug", element: <Published /> },
      { path: "reports", element: <Reports /> },
      { path: "calendar", element: <Calendar /> },
      { path: "calendar/:list", element: <WorkList /> },
      { path: "mail-calendar", element: <MailCalendar /> },
      { path: "work/task/:id", element: <WorkItem kind="task"/> },
      { path: "work/activity/:id", element: <WorkItem kind="activity"/> },
      { path: "accounts/:id?", element: <Records kind="account" /> },
      { path: "contacts/:id?", element: <Records kind="contact" /> },
      { path: "deals/:id?", element: <Records kind="deal" /> },
      { path: "objects", element: <Objects /> },
      { path: "objects/:object/:id?", element: <Records kind="record" /> },
      { path: "present/:object/:id", element: <PresentationPage /> },
      { path: "approvals", element: <Approvals /> },
      { path: "connections", element: <AdminSection section="legacy" /> },
      { path: "admin", element: <AdminSection section="workspace" /> },
      { path: "admin/integrations/:item?", element: <AdminSection section="integrations" /> },
      { path: "admin/workflows/:item?", element: <AdminSection section="workflows" /> },
      { path: "admin/data", element: <AdminSection section="data" /> },
      { path: "admin/audit", element: <AdminSection section="audit" /> },
      { path: "admin/policy", element: <AdminSection section="policy" /> },
      { path: "admin/access", element: <AdminSection section="access" /> },
      { path: "admin/members", element: <AdminSection section="members" /> },
      { path: "admin/objects/:object?", element: <AdminSection section="objects" /> },
      { path: "admin/pipelines", element: <AdminSection section="pipelines" /> },
      { path: "admin/connections", element: <AdminSection section="connections" /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
