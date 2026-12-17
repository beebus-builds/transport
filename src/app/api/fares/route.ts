import { NextResponse } from "next/server";
import { publicFareProducts } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public fare board across every operator. */
export async function GET() {
  const rows = await publicFareProducts();
  return NextResponse.json({
    fares: rows.map((r) => ({
      id: r.id,
      operatorId: r.operator_id,
      operatorName: r.operator_name,
      operatorSlug: r.operator_slug,
      code: r.code,
      name: r.name,
      description: r.description,
      price: Number(r.price),
      currency: r.currency,
      validityMinutes: Number(r.validity_minutes),
    })),
  });
}
