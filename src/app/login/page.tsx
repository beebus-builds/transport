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
      <main className="center-screen">
        <div className="card narrow" style={{ width: "100%", padding: 28 }}>
          <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Sign in</h1>
          <p className="hint" style={{ marginTop: 0, marginBottom: 22 }}>
            Operator and driver accounts.
          </p>
          <LoginForm />
          <p className="hint mt-4" style={{ marginBottom: 0 }}>
            Demo operator: <code>operator@transport.app</code>
            <br />
            Demo driver: <code>driver1@transport.app</code>
            <br />
            Password: <code>transport123</code>
          </p>
        </div>
      </main>
    </>
  );
}
