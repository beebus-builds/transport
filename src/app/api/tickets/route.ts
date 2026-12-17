import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { consumeToken, issuePublicTicket, publicTicketLookup } from "@/lib/db";
import { clientIp } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ticketCode(length = 10): string {
  const bytes = randomBytes(length * 2);
  let out = "";
  for (const b of bytes) {
    if (b >= 224) continue; // unbiased modulo 32
    out += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (out.length >= length) break;
  }
  return out;
}

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Public status lookup by capability code: GET /api/tickets?code=... */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = normalizeCode(url.searchParams.get("code") ?? "");
  if (code.length < 6 || code.length > 24) {
    return NextResponse.json({ error: "Ticket code required" }, { status: 400 });
  }
  const row = await publicTicketLookup(code);
  if (!row) {
    return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  }
  return NextResponse.json({
    ticket: {
      code: row.ticket_code,
      status: row.status,
      productName: row.product_name,
      operatorName: row.operator_name,
      price: Number(row.price),
      currency: row.currency,
      validFrom: row.valid_from,
      validUntil: row.valid_until,
      usedAt: row.used_at,
      holderName: row.holder_name,
    },
  });
}

/**
 * Reserve / buy a mobile ticket for an active fare product. The server copies
 * price, currency and validity from the product (never trusts the body).
 *
 * Payment model: pay-on-board — the rider shows the ticket code to the driver,
 * who validates it and collects payment. No card data touches this server.
 */
export async function POST(req: Request) {
  const limit = await consumeToken(`ticket:${clientIp(req)}`, 10, 0.2);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate_limited", retryAfterMs: limit.retryAfterMs },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000) || 1),
        },
      }
    );
  }

  let body: {
    productId?: string;
    holderName?: string;
    holderPhone?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const productId = typeof body.productId === "string" ? body.productId : "";
  if (!UUID_RE.test(productId)) {
    return NextResponse.json({ error: "Invalid fare product" }, { status: 400 });
  }
  const holderName =
    typeof body.holderName === "string" && body.holderName.trim()
      ? body.holderName.trim().slice(0, 80)
      : null;
  const holderPhone =
    typeof body.holderPhone === "string" && body.holderPhone.trim()
      ? body.holderPhone.trim().slice(0, 30)
      : null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const code = ticketCode();
    try {
      const row = await issuePublicTicket(
        productId,
        code,
        holderName,
        holderPhone
      );
      if (!row) {
        return NextResponse.json(
          { error: "That fare is no longer available" },
          { status: 404 }
        );
      }
      return NextResponse.json(
        {
          ticket: {
            id: row.ticket_id,
            code: row.ticket_code,
            operatorId: row.operator_id,
            operatorName: row.operator_name,
            productName: row.product_name,
            price: Number(row.price),
            currency: row.currency,
            status: row.status,
            validFrom: row.valid_from,
            validUntil: row.valid_until,
            createdAt: row.created_at,
          },
        },
        { status: 201 }
      );
    } catch (err) {
      // Extremely unlikely code collision: retry with a fresh code.
      if (err instanceof Error && /unique/i.test(err.message) && attempt < 2) {
        continue;
      }
      return NextResponse.json(
        { error: "Could not issue ticket" },
        { status: 500 }
      );
    }
  }
  return NextResponse.json({ error: "Could not issue ticket" }, { status: 500 });
}
