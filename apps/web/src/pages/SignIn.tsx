import { QRCodeCanvas } from "qrcode.react";
import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router";
import logoUrl from "../../../../design/terr-app/system/assets/terr-logo-light.svg";
import { ApiError, authPost, describeError } from "../api.js";
import { useAccess, sessionKey } from "../session.js";
import { safeNext } from "../text.js";
import { ErrorState, Loading } from "../ui/states.js";

export function SignInPage() {
  const access = useAccess();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const [invite, setInvite] = useState(window.location.pathname === "/accept-invite");
  const [token, setToken] = useState(() => invite ? new URLSearchParams(location.hash.slice(1)).get("token") ?? "" : "");
  useEffect(() => {
    if (location.hash && invite) history.replaceState(history.state, "", location.pathname);
  }, [invite]);
  const [recovery, setRecovery] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = () => client.invalidateQueries({ queryKey: sessionKey });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.kind === "unauthenticated") {
        setError(e.code === "invalid_credentials" ? "Check your email and password." : "Check the code or sign in again.");
        await refresh();
      } else {
        setError(invite && e instanceof ApiError && ["validation", "conflict", "not_found"].includes(e.kind)
          ? "Check your invitation and password. Ask your admin for a fresh invitation if it expired." : describeError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      if (access.state === "signed_out") {
        const password = data.get("password");
        if (invite) {
          await authPost("/auth/invite/accept", { token: String(data.get("token")).trim(), password });
          setToken("");
          setInvite(false);
          setNotice("Password saved. Sign in with your invited email to set up your authenticator.");
          return;
        }
        await authPost("/auth/login", { email: String(data.get("email")).trim(), password });
      } else if (access.state === "needs_enrollment") {
        if (!setup) {
          setSetup(await authPost<{ secret: string; otpauthUri: string }>("/auth/totp/setup"));
          return;
        }
        const result = await authPost<{ recoveryCodes: string[] }>("/auth/totp/confirm", { code: data.get("code") });
        setSetup(null);
        setCodes(result.recoveryCodes);
        return;
      } else if (access.state === "needs_code") {
        await authPost("/auth/mfa", { code: String(data.get("code")).trim() });
      }
      await refresh();
    });
  }

  if (access.state === "loading") return <Loading label="Checking your session…" />;
  if (access.state === "ready") return <Navigate to={safeNext(params.get("next"))} replace />;
  const login = access.state === "signed_out";
  const enroll = access.state === "needs_enrollment";
  const verify = access.state === "needs_code";
  const codeInput = <label>{verify && recovery ? "Recovery code" : "Authenticator code"}
    <input required name="code" autoComplete="one-time-code" inputMode={verify && recovery ? "text" : "numeric"}
      maxLength={verify && recovery ? 32 : 6} pattern={verify && recovery ? undefined : "[0-9]{6}"} />
  </label>;

  return (
    <main className="auth-page" id="main">
      <div className="auth-card">
        <img src={logoUrl} alt="Terr" width={120} height={30} />
        {notice && <p role="status">{notice}</p>}
        {access.state === "error" ? (
          <ErrorState error={access.error} title="Terr can't check your session" action={<button className="button" onClick={() => void refresh()}>Retry</button>} />
        ) : codes.length && !login ? <>
          <h1>Save your recovery codes</h1>
          <p>Store these single-use codes in a safe place. They won’t appear again.</p>
          <div className="recovery-list">{codes.map(c => <code key={c}>{c}</code>)}</div>
          <button className="button" disabled={busy} onClick={() => void run(async () => { await refresh(); setCodes([]); })}>I’ve saved my codes</button>
        </> : access.state === "needs_workspace" ? <>
          <h1>Choose a workspace</h1>
          {!access.session.workspaces.length && <p>No active memberships. Ask your administrator for access.</p>}
          {access.session.workspaces.map(w => <button key={w.id} disabled={busy} className="button" onClick={() => void run(async () => {
            await authPost("/auth/tenant", { tenantId: w.id });
            window.location.replace(safeNext(params.get("next")));
          })}>{w.name}</button>)}
        </> : (
          <form key={access.state + String(invite) + String(recovery)} onSubmit={submit}>
            {login && <>
              <h1>{invite ? "Accept invitation" : "Sign in"}</h1>
              {invite ? <label>Invitation code<input name="token" defaultValue={token} type="password" autoComplete="off" required /></label>
                : <label>Email<input name="email" type="email" autoComplete="username" required /></label>}
              <label>{invite ? "New password" : "Password"}<input name="password" type="password" required
                minLength={invite ? 12 : undefined} autoComplete={invite ? "new-password" : "current-password"} /></label>
              {invite && <p>Use 12–256 characters and leave out your email name.</p>}
            </>}
            {enroll && <>
              <h1>Set up your authenticator</h1>
              {!setup ? <p>Have your authenticator app ready to scan a QR code.</p> : <>
                <p>In your authenticator app, add an account and scan this QR code. Then enter the six-digit code.</p>
                <QRCodeCanvas className="setup-qr" role="img" aria-label="Authenticator setup QR code"
                  value={setup.otpauthUri} size={224} level="M" marginSize={4} />
                <details className="setup-manual">
                  <summary>Can’t scan? Use a setup key</summary>
                  <p>Add a time-based account for Terr with this key.</p>
                  <code className="setup-key">{setup.secret}</code>
                </details>
                {codeInput}
              </>}
            </>}
            {verify && <><h1>Verify your identity</h1>{codeInput}</>}
            <button disabled={busy} className="button">{busy ? "Please wait…" : login ? invite ? "Set password" : "Sign in" : enroll && !setup ? "Show QR code" : "Verify"}</button>
            {login && <button className="quiet" type="button" disabled={busy} onClick={() => { setInvite(!invite); setError(""); setNotice(""); }}>
              {invite ? "Back to sign in" : "Accept an invitation"}</button>}
            {verify && <button className="quiet" type="button" disabled={busy} onClick={() => { setRecovery(!recovery); setError(""); }}>
              {recovery ? "Use authenticator" : "Use a recovery code"}</button>}
          </form>
        )}
        {error && <p role="alert">{error}</p>}
        {!login && !codes.length && <button className="quiet" disabled={busy} onClick={() => void run(async () => {
          await authPost("/auth/logout");
          window.location.reload();
        })}>Sign out</button>}
      </div>
    </main>
  );
}
