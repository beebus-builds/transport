import { NextResponse } from "next/server";
import { consumeToken, clientIp, publicQuery } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Remove a subscription by endpoint. Idempotent by design: unsubscribing an
 * unknown endpoint is still a 200, so a stale client state can always reset.
 */
export async function POST(req: Request) {
  const limit = await consumeToken(`pushsub:${clientIp(req)}`, 20, 1 / 60);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000) || 0) } }
    );
  }

  let endpoint: unknown;
  try {
    endpoint = ((await req.json()) as { endpoint?: unknown }).endpoint;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof endpoint !== "string" || !endpoint || endpoint.length > 2048) {
    return NextResponse.json({ error: "Invalid endpoint" }, { status: 400 });
  }

  await publicQuery(`delete from push_subscriptions where endpoint = $1`, [endpoint]);
  return NextResponse.json({ ok: true });
}
