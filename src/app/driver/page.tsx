import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { resolveSession } from "@/lib/session";
import { withTenant } from "@/lib/db";
import DriverApp from "./DriverApp";

export const dynamic = "force-dynamic";

export default async function DriverPage() {
  // Live session: deactivation / bus reassignment / password reset by the
  // operator takes effect here immediately (redirect to sign-in).
  const session = await resolveSession();
  if (!session) redirect("/login");
  if (session.role !== "driver") redirect("/operator");

  let label = "UNASSIGNED";
  if (session.vehicleId) {
    const rows = await withTenant(session.operatorId, (q) =>
      q(`select label from vehicles where id = $1 limit 1`, [session.vehicleId])
    );
    if (rows[0]) label = rows[0].label;
  }

  return (
    <>
      <TopBar session={session} />
      <DriverApp session={session} vehicleLabel={label} />
    </>
  );
}
