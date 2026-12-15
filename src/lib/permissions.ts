/**
 * The permission catalogue — single source of truth for what an operator
 * hands over when they create a driver account.
 *
 * The operator UI renders these lists, the handover message is built from
 * them, and the API routes enforce exactly the "cannot" side:
 *
 *   - role / operator_id / vehicle_id always come from the server-side
 *     session (resolved live from the database), never from the request body
 *   - operator-only routes reject drivers with 401
 *   - driver routes reject operators, drivers without a bus, and drivers who
 *     have not yet changed their temporary password with 403
 *   - database RLS scopes every tenant table to the session's operator_id
 *
 * Keep this file and the route guards in sync.
 */

export type Permission = {
  id: string;
  label: string;
  detail: string;
};

export const DRIVER_CAN: Permission[] = [
  {
    id: "driver.signin",
    label: "Sign in to the driver app",
    detail: "Signs in at /login and lands on /driver (the broadcast screen).",
  },
  {
    id: "driver.shift",
    label: "Start and stop their own shift",
    detail:
      "POST /api/shift creates/ends a trip stamped with their own driver_id — nobody else's shift can be touched.",
  },
  {
    id: "driver.broadcast",
    label: "Broadcast live GPS for their assigned bus only",
    detail:
      "POST /api/positions every ~10s. The server stamps operator_id, vehicle_id and driver_id from the session, so the driver cannot broadcast as a different bus.",
  },
  {
    id: "driver.change_password",
    label: "Change their own password",
    detail:
      "POST /api/auth/change-password. Mandatory on first sign-in after the operator hands over a temporary password.",
  },
  {
    id: "driver.view_own",
    label: "See their own name, assigned bus and data usage",
    detail:
      "The /driver screen shows their bus label, pings sent and projected data cost. Nothing about other drivers or the fleet.",
  },
];

export const DRIVER_CANNOT: Permission[] = [
  {
    id: "driver.no_operator_console",
    label: "Open the operator console or any operator API",
    detail:
      "/operator redirects drivers away; /api/operator/* returns 401 for a driver session.",
  },
  {
    id: "driver.no_fleet_management",
    label: "Add buses, create or edit driver accounts, or view fleet stats",
    detail:
      "Fleet list, driver roster and stats are operator-only. A driver sees none of them.",
  },
  {
    id: "driver.no_other_bus_or_tenant",
    label: "Broadcast for a different bus or a different company",
    detail:
      "The bus comes from the live server-side session, and Postgres RLS hides every other operator's data. Client-supplied vehicle/driver IDs are ignored.",
  },
  {
    id: "driver.no_escalation",
    label: "Change their own role, company or assigned bus",
    detail:
      "Role is hardcoded to 'driver' and operator_id is forced from the operator's session at creation. Only the operator can reassign the bus.",
  },
  {
    id: "driver.no_broadcast_until_ready",
    label: "Broadcast before the first password change or bus assignment",
    detail:
      "403 password_change_required until the temporary password is replaced; 403 no_vehicle_assigned until the operator assigns a bus.",
  },
];

export const OPERATOR_CAN: Permission[] = [
  {
    id: "operator.create_driver",
    label: "Create driver accounts inside their own company",
    detail:
      "POST /api/operator/drivers forces role='driver' and their own operator_id, records created_by, and hands back a one-time temporary password.",
  },
  {
    id: "operator.assign_vehicle",
    label: "Assign, reassign or unassign a driver's bus",
    detail:
      "PATCH /api/operator/drivers. One active driver per bus. Reassignment revokes the driver's current session so the new bus takes effect at next sign-in.",
  },
  {
    id: "operator.revoke_access",
    label: "Deactivate a driver (instantly revokes their sign-in)",
    detail:
      "PATCH active=false ends any running shift and bumps session_version, so existing sessions stop working immediately — not at cookie expiry.",
  },
  {
    id: "operator.reset_password",
    label: "Reset a driver's password and hand over a new temporary one",
    detail:
      "PATCH resetPassword=true revokes old sessions, sets must_change_password, and returns the temporary password to the operator exactly once.",
  },
  {
    id: "operator.fleet",
    label: "Manage the fleet and watch it live",
    detail:
      "Buses, driver roster and usage stats — scoped by RLS to their company only.",
  },
];

export const OPERATOR_CANNOT: Permission[] = [
  {
    id: "operator.no_other_tenant",
    label: "See or touch another company's buses, drivers or positions",
    detail:
      "Enforced by Postgres Row Level Security on the restricted app_runtime role, not just by app queries.",
  },
  {
    id: "operator.no_driver_impersonation",
    label: "Act as a driver (broadcast GPS or work a shift)",
    detail:
      "/driver redirects operators to /operator; driver routes return 401 for an operator session.",
  },
  {
    id: "operator.no_new_companies",
    label: "Create another operator (company) account from this console",
    detail:
      "Companies are provisioned by the platform administrator (seed / direct DB). The console only manages drivers inside the signed-in operator's company.",
  },
];

export const HANDOVER_STEPS = [
  "Operator creates the driver account (name, email, phone, assigned bus, temporary password).",
  "Operator hands the driver the sign-in address, email and temporary password over a private channel — in person or by phone, never in a group chat.",
  "Driver signs in, is forced to set their own password, then taps START to broadcast for their assigned bus only.",
  "Operator can reassign the bus, reset the password or deactivate the account at any time; existing sessions are revoked immediately.",
];

export type HandoverDriver = {
  fullName: string;
  email: string;
  phone?: string | null;
  vehicleLabel?: string | null;
};

/** Plain-text handover message the operator can copy to the driver. */
export function buildHandoverMessage(
  driver: HandoverDriver,
  temporaryPassword: string,
  origin: string
): string {
  return [
    `Your Transport driver account (${driver.vehicleLabel ?? "no bus assigned yet"})`,
    `Sign in: ${origin}/login`,
    `Email: ${driver.email}`,
    `Temporary password: ${temporaryPassword}`,
    "You will be asked to set your own password at first sign-in.",
    "After that: open the app, tap START, and drive. Your position is shared only while the app is running.",
    "You can start/stop your shift and broadcast GPS for your assigned bus. You cannot open the operator console or see other buses.",
  ].join("\n");
}
