import { useAccess } from "../session.js";

/** The start page: who you are and where. Sections join the top bar as they are built (milestone D). */
export function HomePage() {
  const access = useAccess();
  if (access.state !== "ready") return null;
  const { me } = access;
  return (
    <section className="home" aria-labelledby="home-title">
      <p className="eyebrow">Workspace</p>
      <h1 id="home-title">{me.tenantName ?? "Your workspace"}</h1>
      <p className="lede">
        Signed in as <strong>{me.displayName ?? me.email}</strong>, {me.role.replace(/_/g, " ")}.
      </p>
    </section>
  );
}
