import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { resolveSession } from "@/lib/session";
import LoginForm from "./LoginForm";

export default async function LoginPage() {
  // Live session, not just the JWT: if the operator revoked this account
  // (deactivated / password reset), the cookie alone must not bounce the
  // driver between /login and /driver forever — show the sign-in form.
  const session = await resolveSession();
  if (session) {
    redirect(session.role === "driver" ? "/driver" : "/operator");
  }

  return (
    <>
      <TopBar session={null} />
      <main className="center-screen" id="main-content">
        <div className="card narrow auth-card">
          <h1>Sign in</h1>
          <p className="hint" style={{ marginTop: 0, marginBottom: 22 }}>
            Operator and driver accounts — riders don&apos;t need an account.
          </p>
          <LoginForm />
          <div className="demo-box">
            <strong style={{ color: "var(--text)" }}>Demo accounts</strong>
            <br />
            Operator: <code>operator@transport.app</code>
            <br />
            Driver: <code>driver1@transport.app</code>
            <br />
            Password: <code>transport123</code>
          </div>
        </div>
      </main>
    </>
  );
}
