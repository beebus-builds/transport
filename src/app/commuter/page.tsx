import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";
import CommuterApp from "./CommuterApp";

export const dynamic = "force-dynamic";

export default async function CommuterPage() {
  const session = await getSession();

  return (
    <>
      <TopBar session={session} />
      <CommuterApp />
    </>
  );
}
