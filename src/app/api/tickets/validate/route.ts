import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { resolveSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Driver ticket check: validates one ticket code inside the driver's own
 * operator (RLS scoped). An active, unexpired ticket becomes `used` at this
 * driver's assigned bus; an expired ticket is marked `expired` in place.
 */
export async function POST(req: Request) {
  const session = await resolveSession();
  if (!session || session.role !== "driver") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.mustChangePassword) {
    return NextResponse.json(
      { error: "password_change_required" },
      { status: 403 }
    );
  }
  if (!session.vehicleId) {
    return NextResponse.json(
      { error: "no_vehicle_assigned" },
      { status: 403 }
    );
  }

  let body: { code?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const code = (body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length < 6 || code.length > 24) {
    return NextResponse.json({ error: "Enter a valid ticket code" }, { status: 400 });
  }

  const result = await withTenant(session.operatorId, async (q) => {
    const rows = await q(
      `select t.id, t.code, t.status, t.valid_until, t.used_at,
              t.price::float8 as price, t.currency,
              fp.name as product_name
         from fare_tickets t
         join fare_products fp on fp.id = t.product_id
        where t.code = $1
        limit 1`,
      [code]
    );
    const ticket = rows[0];
    if (!ticket) return { kind: "not_found" as const };

    if (ticket.status === "active") {
      const expired = new Date(ticket.valid_until).getTime() <= Date.now();
      if (expired) {
        await q(
          `update fare_tickets set status = 'expired' where id = $1 and status = 'active'`,
          [ticket.id]
        );
        return { kind: "expired" as const, ticket: { ...ticket, status: "expired" } };
      }
      const updated = await q(
        `update fare_tickets
            set status = 'used', used_at = now(),
                used_by = $2, vehicle_id = $3
          where id = $1 and status = 'active' and valid_until > now()
          returning id, code, status, valid_until, used_at,
                    price::float8 as price, currency`,
        [ticket.id, session.uid, session.vehicleId]
      );
      if (updated[0]) {
        return {
          kind: "ok" as const,
          ticket: { ...ticket, ...updated[0], product_name: ticket.product_name },
        };
      }
      // Raced with another validation/expiry: re-read the current state.
      const recheck = await q(
        `select status, used_at from fare_tickets where id = $1`,
        [ticket.id]
      );
      return {
        kind: recheck[0]?.status === "used" ? ("used" as const) : ("expired" as const),
        ticket: { ...ticket, ...(recheck[0] ?? {}) },
      };
    }

    if (ticket.status === "used") return { kind: "used" as const, ticket };
    if (ticket.status === "expired") return { kind: "expired" as const, ticket };
    return { kind: "cancelled" as const, ticket };
  });

  if (result.kind === "not_found") {
    return NextResponse.json(
      { error: "Ticket not found — is it from another operator?" },
      { status: 404 }
    );
  }
  if (result.kind === "ok") {
    const t = result.ticket;
    return NextResponse.json({
      ok: true,
      ticket: {
        code: t.code,
        status: t.status,
        productName: t.product_name,
        price: Number(t.price),
        currency: t.currency,
        validUntil: t.valid_until,
        usedAt: t.used_at,
      },
    });
  }

  const messages: Record<string, string> = {
    used: "Ticket already used",
    expired: "Ticket has expired",
    cancelled: "Ticket was cancelled",
  };
  return NextResponse.json(
    {
      error: messages[result.kind] ?? "Ticket rejected",
      ticket: {
        code: result.ticket.code,
        status: result.kind,
        productName: result.ticket.product_name,
        price: Number(result.ticket.price),
        currency: result.ticket.currency,
        validUntil: result.ticket.valid_until,
        usedAt: result.ticket.used_at ?? null,
      },
    },
    { status: 409 }
  );
}
