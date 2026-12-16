import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { resolveSession } from "@/lib/session";
import { withTenant } from "@/lib/db";
import DriverApp from "./DriverApp";
import DriverAppCapacitor from "./DriverAppCapacitor";

export const dynamic = "force-dynamic";

export default async function DriverPage() {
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

  // Check if we're running in a Capacitor-native shell.
  // The client-side component will switch to background-safe location.
  // We render both and let the client app.tsx decide which to use.
  return (
    <>
      <TopBar session={session} />
      <DriverApp session={session} vehicleLabel={label} />
    </>
  );
}
