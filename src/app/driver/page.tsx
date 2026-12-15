import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import DriverApp from "./DriverApp";

export const dynamic = "force-dynamic";

export default async function DriverPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "driver") redirect("/operator");

  let label = "UNASSIGNED";
  if (session.vehicleId) {
    const sql = db();
    const rows = (await sql`
      select label from vehicles where id = ${session.vehicleId} limit 1
    `) as Array<{ label: string }>;
    if (rows[0]) label = rows[0].label;
  }

  return (
    <>
      <TopBar session={session} />
      <DriverApp session={session} vehicleLabel={label} />
    </>
  );
}
