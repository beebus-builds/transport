import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { generateTemporaryPassword, hashPassword } from "@/lib/auth";
import { requireOperatorSession } from "@/lib/session";
import {
  DRIVER_CAN,
  DRIVER_CANNOT,
  HANDOVER_STEPS,
} from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[+()\-.\s\d]{7,20}$/;

/**
 * Operator-only driver management — the account-lifecycle side of the
 * operator→driver handover.
 *
 *   GET    roster (own company only, via RLS + the live operator session)
 *   POST   create a driver account; returns a one-time handover object
 *   PATCH  reassign/unassign bus · deactivate/reactivate · reset password
 *
 * Invariants enforced here (never trust the request body for identity):
 *   - role is hardcoded to 'driver'; operator_id is the session's tenant
 *   - created_by records which operator user created/reset the account
 *   - one ACTIVE driver per bus (409 if the bus already has one)
 *   - bus change / deactivation / password reset bump session_version, so
 *     the driver's existing cookie stops working on the next request
 *     (see src/lib/session.ts) and any running shift is ended
 *   - temporary passwords are returned exactly once (create/reset response)
 *     and set must_change_password so the driver must replace them
 */

type DriverRow = {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  vehicle_id: string | null;
  vehicle_label: string | null;
  role: string;
  active: boolean;
  must_change_password: boolean;
  created_at: string;
  created_by_name: string | null;
  last_login_at: string | null;
};

const DRIVER_SELECT = `
  select u.id, u.full_name, u.email, u.phone, u.vehicle_id,
         v.label as vehicle_label, u.role, u.active,
         u.must_change_password, u.created_at, u.last_login_at,
         c.full_name as created_by_name
    from users u
    left join vehicles v on v.id = u.vehicle_id
    left join users c on c.id = u.created_by
`;

function permissionsSummary() {
  return {
    can: DRIVER_CAN.map((p) => p.label),
    cannot: DRIVER_CANNOT.map((p) => p.label),
    steps: HANDOVER_STEPS,
  };
}

function handoverFor(
  driver: { full_name: string; email: string; phone: string | null },
  vehicleLabel: string | null,
  temporaryPassword: string | null
) {
  return {
    loginPath: "/login",
    email: driver.email,
    phone: driver.phone,
    assignedVehicleLabel: vehicleLabel,
    // Present only when the server generated it: shown to the operator
    // exactly once so they can hand it over. Never stored or re-served.
    ...(temporaryPassword ? { temporaryPassword } : {}),
    mustChangePassword: true,
    ...permissionsSummary(),
  };
}

async function vehicleLabelFor(
  q: (t: string, p?: any[]) => Promise<any[]>,
  vehicleId: string | null
): Promise<string | null> {
  if (!vehicleId) return null;
  const rows = await q(`select label from vehicles where id = $1 limit 1`, [
    vehicleId,
  ]);
  return rows[0]?.label ?? null;
}

/** Another ACTIVE driver already on this bus? Returns their name. */
async function activeDriverOnBus(
  q: (t: string, p?: any[]) => Promise<any[]>,
  vehicleId: string,
  excludeDriverId: string | null
): Promise<string | null> {
  const rows = await q(
    `select full_name from users
      where vehicle_id = $1 and role = 'driver' and active
        and ($2::uuid is null or id <> $2)
      limit 1`,
    [vehicleId, excludeDriverId]
  );
  return rows[0]?.full_name ?? null;
}

export async function GET() {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const drivers: DriverRow[] = await withTenant(session.operatorId, (q) =>
    q(
      `${DRIVER_SELECT}
        where u.operator_id = $1 and u.role = 'driver'
        order by u.active desc, u.full_name`,
      [session.operatorId]
    )
  );

  return NextResponse.json({ drivers });
}

export async function POST(req: Request) {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    fullName?: string;
    email?: string;
    phone?: string | null;
    password?: string;
    vehicleId?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const fullName = (body.fullName ?? "").trim();
  const email = (body.email ?? "").trim().toLowerCase();
  const phone =
    typeof body.phone === "string" && body.phone.trim().length > 0
      ? body.phone.trim()
      : null;
  // Password optional: blank means "generate a temporary one and hand it
  // over" — the generated value comes back once in `handover`.
  const suppliedPassword = body.password ?? "";
  const generatedPassword =
    suppliedPassword.length === 0 ? generateTemporaryPassword() : null;
  const password = generatedPassword ?? suppliedPassword;

  if (!fullName || !email) {
    return NextResponse.json(
      { error: "Name and email are required" },
      { status: 400 }
    );
  }
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }
  if (phone && !PHONE_RE.test(phone)) {
    return NextResponse.json({ error: "Invalid phone number" }, { status: 400 });
  }
  if (!generatedPassword && password.length < 8) {
    return NextResponse.json(
      { error: "Password must be 8+ characters (or leave blank to generate a temporary one)" },
      { status: 400 }
    );
  }

  const vehicleId =
    typeof body.vehicleId === "string" && body.vehicleId.length > 0
      ? body.vehicleId
      : null;

  try {
    const { driver, vehicleLabel } = await withTenant(
      session.operatorId,
      async (q) => {
        let label: string | null = null;
        if (vehicleId) {
          // RLS scopes this to the caller's tenant, so a vehicle ID from
          // another operator simply returns nothing.
          label = await vehicleLabelFor(q, vehicleId);
          if (label === null) throw new Error("UNKNOWN_VEHICLE");
          const takenBy = await activeDriverOnBus(q, vehicleId, null);
          if (takenBy) throw new Error(`VEHICLE_TAKEN:${takenBy}`);
        }
        const rows = await q(
          `insert into users
             (operator_id, email, password_hash, full_name, phone, role,
              vehicle_id, must_change_password, created_by)
           values ($1,$2,$3,$4,$5,'driver',$6,true,$7)
           returning id, full_name, email, phone, vehicle_id`,
          [
            session.operatorId,
            email,
            hashPassword(password),
            fullName,
            phone,
            vehicleId,
            session.uid,
          ]
        );
        return { driver: rows[0], vehicleLabel: label };
      }
    );

    return NextResponse.json(
      {
        driver,
        handover: handoverFor(driver, vehicleLabel, generatedPassword),
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof Error && err.message === "UNKNOWN_VEHICLE") {
      return NextResponse.json({ error: "Unknown vehicle" }, { status: 400 });
    }
    if (err instanceof Error && err.message.startsWith("VEHICLE_TAKEN:")) {
      return NextResponse.json(
        {
          error: `That bus is already assigned to ${err.message.slice("VEHICLE_TAKEN:".length)} — reassign or deactivate them first`,
        },
        { status: 409 }
      );
    }
    const message =
      err instanceof Error && /unique/i.test(err.message)
        ? "That email is already registered"
        : "Could not create driver";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}

export async function PATCH(req: Request) {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    driverId?: string;
    fullName?: string;
    phone?: string | null;
    vehicleId?: string | null;
    active?: boolean;
    resetPassword?: boolean;
    newPassword?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const driverId = typeof body.driverId === "string" ? body.driverId : "";
  if (!driverId) {
    return NextResponse.json({ error: "driverId is required" }, { status: 400 });
  }

  const hasVehicle = Object.prototype.hasOwnProperty.call(body, "vehicleId");
  const hasPhone = Object.prototype.hasOwnProperty.call(body, "phone");
  const hasName = Object.prototype.hasOwnProperty.call(body, "fullName");
  const hasActive = typeof body.active === "boolean";

  if (hasName && !(typeof body.fullName === "string" && body.fullName.trim())) {
    return NextResponse.json({ error: "Full name cannot be empty" }, { status: 400 });
  }
  const phoneValue =
    body.phone === null || body.phone === undefined
      ? null
      : typeof body.phone === "string"
        ? body.phone.trim() || null
        : undefined;
  if (hasPhone && phoneValue === undefined) {
    return NextResponse.json({ error: "Invalid phone number" }, { status: 400 });
  }
  if (hasPhone && phoneValue && !PHONE_RE.test(phoneValue)) {
    return NextResponse.json({ error: "Invalid phone number" }, { status: 400 });
  }
  const vehicleId =
    typeof body.vehicleId === "string" && body.vehicleId.length > 0
      ? body.vehicleId
      : null;
  if (hasVehicle && body.vehicleId !== null && body.vehicleId !== undefined && typeof body.vehicleId !== "string") {
    return NextResponse.json({ error: "Invalid vehicleId" }, { status: 400 });
  }

  const generatedPassword = body.resetPassword
    ? body.newPassword && body.newPassword.length >= 8
      ? null
      : generateTemporaryPassword()
    : null;
  if (
    body.resetPassword &&
    body.newPassword &&
    body.newPassword.length > 0 &&
    body.newPassword.length < 8
  ) {
    return NextResponse.json(
      { error: "New password must be 8+ characters" },
      { status: 400 }
    );
  }

  try {
    const result = await withTenant(session.operatorId, async (q) => {
      const existing = await q(
        `select id, full_name, email, phone, vehicle_id, active
           from users
          where id = $1 and role = 'driver'
          limit 1`,
        [driverId]
      );
      const current = existing[0] as
        | {
            id: string;
            full_name: string;
            email: string;
            phone: string | null;
            vehicle_id: string | null;
            active: boolean;
          }
        | undefined;
      if (!current) throw new Error("DRIVER_NOT_FOUND");

      // Password reset: revoke sessions, force change at next sign-in,
      // end any running shift. Temporary password returned once.
      if (body.resetPassword) {
        const pw = generatedPassword ?? (body.newPassword as string);
        await q(
          `update users
              set password_hash = $2, must_change_password = true,
                  session_version = session_version + 1, updated_at = now()
            where id = $1`,
          [driverId, hashPassword(pw)]
        );
        await q(
          `update trips set status = 'ended', ended_at = now()
            where driver_id = $1 and status = 'running'`,
          [driverId]
        );
        const rows = await q(
          `${DRIVER_SELECT} where u.id = $1 limit 1`,
          [driverId]
        );
        return { driver: rows[0] as DriverRow, vehicleLabel: rows[0]?.vehicle_label ?? null };
      }

      const nextVehicleId = hasVehicle ? vehicleId : current.vehicle_id;
      const nextActive = hasActive ? (body.active as boolean) : current.active;
      const nextName = hasName ? (body.fullName as string).trim() : current.full_name;
      const nextPhone = hasPhone ? phoneValue : current.phone;

      if (nextVehicleId && nextVehicleId !== current.vehicle_id) {
        const label = await vehicleLabelFor(q, nextVehicleId);
        if (label === null) throw new Error("UNKNOWN_VEHICLE");
        if (nextActive) {
          const takenBy = await activeDriverOnBus(q, nextVehicleId, driverId);
          if (takenBy) throw new Error(`VEHICLE_TAKEN:${takenBy}`);
        }
      }

      const vehicleChanged = nextVehicleId !== current.vehicle_id;
      const deactivating = current.active && !nextActive;
      // Bus reassignment and deactivation revoke live sessions: the driver
      // signs in again and picks up the new rights (or none).
      const revoke = vehicleChanged || deactivating;

      await q(
        `update users
            set full_name = $2, phone = $3, vehicle_id = $4, active = $5,
                session_version = session_version + $6,
                updated_at = now()
          where id = $1`,
        [
          driverId,
          nextName,
          nextPhone,
          nextVehicleId,
          nextActive,
          revoke ? 1 : 0,
        ]
      );

      if (revoke) {
        await q(
          `update trips set status = 'ended', ended_at = now()
            where driver_id = $1 and status = 'running'`,
          [driverId]
        );
      }

      const rows = await q(
        `${DRIVER_SELECT} where u.id = $1 limit 1`,
        [driverId]
      );
      return { driver: rows[0] as DriverRow, vehicleLabel: rows[0]?.vehicle_label ?? null };
    });

    return NextResponse.json({
      driver: result.driver,
      ...(body.resetPassword
        ? {
            handover: handoverFor(
              result.driver,
              result.vehicleLabel,
              generatedPassword
            ),
          }
        : {}),
    });
  } catch (err) {
    if (err instanceof Error && err.message === "DRIVER_NOT_FOUND") {
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    }
    if (err instanceof Error && err.message === "UNKNOWN_VEHICLE") {
      return NextResponse.json({ error: "Unknown vehicle" }, { status: 400 });
    }
    if (err instanceof Error && err.message.startsWith("VEHICLE_TAKEN:")) {
      return NextResponse.json(
        {
          error: `That bus is already assigned to ${err.message.slice("VEHICLE_TAKEN:".length)}`,
        },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "Could not update driver" },
      { status: 500 }
    );
  }
}
