import { Navigate, useSearchParams } from "react-router";
import logoUrl from "../../../../design/terr-app/system/assets/terr-logo-light.svg";
import { useAccess } from "../session.js";
import { safeNext } from "../text.js";
import { ErrorState, Loading } from "../ui/states.js";

/** Sign-in (D2 builds the form: password, authenticator code, recovery code, workspace picker). */
export function SignInPage() {
  const access = useAccess();
  const [params] = useSearchParams();
  if (access.state === "loading") return <Loading label="Checking your session…" />;
  if (access.state === "ready") return <Navigate to={safeNext(params.get("next"))} replace />;
  return (
    <main className="auth-page" id="main">
      <div className="auth-card">
        <img src={logoUrl} alt="Terr" width={120} height={30} />
        <h1>Sign in</h1>
        {access.state === "error" ? (
          <ErrorState error={access.error} title="Terr can't check your session" />
        ) : (
          <p>Signing in from the browser is the next step of the web app. Until then, sign in with the terminal tools.</p>
        )}
      </div>
    </main>
  );
}
