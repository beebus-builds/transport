import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { requireOperatorSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ProductRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  price: number;
  currency: string;
  validity_minutes: number;
  active: boolean;
  created_at: string;
};

const PRODUCT_SELECT = `
  select id, code, name, description, price::float8 as price, currency,
         validity_minutes, active, created_at
    from fare_products
`;

function normalizeProduct(r: any) {
  return {
    id: r.id as string,
    code: r.code as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    price: Number(r.price),
    currency: r.currency as string,
    validityMinutes: Number(r.validity_minutes),
    active: Boolean(r.active),
    createdAt: r.created_at as string,
  };
}

export async function GET() {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const rows: ProductRow[] = await withTenant(session.operatorId, (q) =>
    q(`${PRODUCT_SELECT} where operator_id = $1 order by active desc, price, name`, [
      session.operatorId,
    ])
  );
  return NextResponse.json({ fares: rows.map(normalizeProduct) });
}

export async function POST(req: Request) {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    code?: string;
    name?: string;
    description?: string | null;
    price?: number | string;
    currency?: string;
    validityMinutes?: number | string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const name = (body.name ?? "").trim();
  const rawCode = (body.code ?? "").trim().toUpperCase();
  const code =
    rawCode ||
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 20);
  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim().slice(0, 300)
      : null;
  const price = Number(body.price);
  const currency = ((body.currency ?? "NPR").trim().toUpperCase() || "NPR").slice(0, 8);
  const validityMinutes = Math.round(Number(body.validityMinutes ?? 120));

  if (!name) {
    return NextResponse.json({ error: "Fare name is required" }, { status: 400 });
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,19}$/.test(code)) {
    return NextResponse.json(
      { error: "Code must be 2–20 letters, digits, - or _ (e.g. SINGLE)" },
      { status: 400 }
    );
  }
  if (!Number.isFinite(price) || price < 0 || price > 100000) {
    return NextResponse.json(
      { error: "Price must be between 0 and 100000" },
      { status: 400 }
    );
  }
  if (!Number.isFinite(validityMinutes) || validityMinutes < 1 || validityMinutes > 10080) {
    return NextResponse.json(
      { error: "Validity must be 1–10080 minutes (up to 7 days)" },
      { status: 400 }
    );
  }

  try {
    const rows = await withTenant(session.operatorId, (q) =>
      q(
        `insert into fare_products
           (operator_id, code, name, description, price, currency, validity_minutes)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning id, code, name, description, price::float8 as price, currency,
                   validity_minutes, active, created_at`,
        [
          session.operatorId,
          code,
          name,
          description,
          price,
          currency,
          validityMinutes,
        ]
      )
    );
    return NextResponse.json(
      { fare: normalizeProduct(rows[0]) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof Error && /unique/i.test(err.message)) {
      return NextResponse.json(
        { error: `A fare with code ${code} already exists` },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Could not create fare" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: {
    fareId?: string;
    active?: boolean;
    name?: string;
    description?: string | null;
    price?: number | string;
    currency?: string;
    validityMinutes?: number | string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const fareId = typeof body.fareId === "string" ? body.fareId : "";
  if (!fareId) {
    return NextResponse.json({ error: "fareId is required" }, { status: 400 });
  }

  const rows = await withTenant(session.operatorId, async (q) => {
    const existing = await q(
      `select id, name, description, price::float8 as price, currency,
              validity_minutes, active
         from fare_products
        where id = $1
        limit 1`,
      [fareId]
    );
    const cur = existing[0];
    if (!cur) return null;

    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : cur.name;
    const description =
      body.description === undefined
        ? cur.description
        : typeof body.description === "string" && body.description.trim()
          ? body.description.trim().slice(0, 300)
          : null;
    const price =
      body.price === undefined ? Number(cur.price) : Number(body.price);
    const currency =
      typeof body.currency === "string" && body.currency.trim()
        ? body.currency.trim().toUpperCase().slice(0, 8)
        : cur.currency;
    const validityMinutes =
      body.validityMinutes === undefined
        ? Number(cur.validity_minutes)
        : Math.round(Number(body.validityMinutes));
    const active =
      typeof body.active === "boolean" ? body.active : Boolean(cur.active);

    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      throw new Error("INVALID_PRICE");
    }
    if (
      !Number.isFinite(validityMinutes) ||
      validityMinutes < 1 ||
      validityMinutes > 10080
    ) {
      throw new Error("INVALID_VALIDITY");
    }

    const updated = await q(
      `update fare_products
          set name = $2, description = $3, price = $4, currency = $5,
              validity_minutes = $6, active = $7
        where id = $1
        returning id, code, name, description, price::float8 as price, currency,
                  validity_minutes, active, created_at`,
      [fareId, name, description, price, currency, validityMinutes, active]
    );
    return updated[0];
  });

  if (!rows) {
    return NextResponse.json({ error: "Fare not found" }, { status: 404 });
  }
  return NextResponse.json({ fare: normalizeProduct(rows) });
}
