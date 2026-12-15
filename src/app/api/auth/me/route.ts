import { NextResponse } from "next/server";
import { resolveSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // Live session, not just the JWT: a revoked/deactivated account reads
  // as signed out here even if its cookie has not expired yet.
  const session = await resolveSession();
  if (!session) return NextResponse.json({ session: null });
  return NextResponse.json({ session });
}
