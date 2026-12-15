// End-to-end proof of the operator→driver handover lifecycle:
//   create (server-generated temp password) → forced password change →
//   broadcast → operator API blocked → bus taken 409 → reassign revokes
//   session →(:, no vehicle 403) → reset password → deactivate/reactivate.
//
// Run against a dev/prod server with the demo seed in place:
//   npm run dev -- -p 3011
//   node scripts/driver-handover-test.mjs
// Leaves the test driver deactivated (accounts are never hard-deleted).

const BASE = process.env.BASE || "http://localhost:3011";
const stamp = Date.now();
const email = `handover-${stamp}@transport.app`;
const newPassword = "DriverNewPass1!";

function pickCookie(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : null;
}

async function call(method, path, { cookie, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: pickCookie(res) || cookie };
}

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
}

const ping = (cookie) =>
  call("POST", "/api/positions", {
    cookie,
    body: { lat: 27.7172, lng: 85.324, accuracy: 5, seq: 1, ts: Date.now() },
  });

// 1. operator sign-in -------------------------------------------------------
const op = await call("POST", "/api/auth/login", {
  body: { email: "operator@transport.app", password: "transport123" },
});
check("operator login", op.status === 200 && op.data.role === "operator");
const oCookie = op.cookie;

const veh = await call("GET", "/api/operator/vehicles", { cookie: oCookie });
const bus03 = (veh.data.vehicles || []).find((v) => v.label === "BUS-03");
const bus01 = (veh.data.vehicles || []).find((v) => v.label === "BUS-01");
check("BUS-03 exists and is free", !!bus03 && !bus03.driver_name, bus03?.label ?? "");

// 2. operator creates the driver (password left blank → server-generated) --
const created = await call("POST", "/api/operator/drivers", {
  cookie: oCookie,
  body: {
    fullName: "Handover Test Driver",
    email,
    phone: "+977 9800000000",
    vehicleId: bus03?.id ?? null,
  },
});
const tempPassword = created.data.handover?.temporaryPassword;
check(
  "driver created with one-time handover",
  created.status === 201 &&
    !!created.data.driver &&
    typeof tempPassword === "string" &&
    tempPassword.length >= 12 &&
    created.data.handover.mustChangePassword === true &&
    created.data.handover.assignedVehicleLabel === "BUS-03" &&
    Array.isArray(created.data.handover.can) &&
    created.data.handover.can.length > 0 &&
    Array.isArray(created.data.handover.cannot),
  JSON.stringify(created.data.handover ?? created.data)
);
const driverId = created.data.driver?.id;

// 3. second active driver on the same bus → 409 ----------------------------
const dupe = await call("POST", "/api/operator/drivers", {
  cookie: oCookie,
  body: {
    fullName: "Second Driver",
    email: `second-${stamp}@transport.app`,
    vehicleId: bus03?.id ?? null,
  },
});
check("bus already has an active driver → 409", dupe.status === 409, dupe.data.error ?? "");

// 4. driver sign-in with the temporary password ------------------------------
const drvLogin = await call("POST", "/api/auth/login", {
  body: { email, password: tempPassword },
});
check(
  "driver signs in with temporary password (forced change flagged)",
  drvLogin.status === 200 && drvLogin.data.mustChangePassword === true,
  JSON.stringify(drvLogin.data)
);
const dCookie = drvLogin.cookie;

// 5. broadcast blocked until the password is changed -------------------------
const blocked = await ping(dCookie);
check(
  "positions blocked before password change (403)",
  blocked.status === 403 && blocked.data.error === "password_change_required",
  JSON.stringify(blocked.data)
);

// 6. driver cannot reach operator APIs ---------------------------------------
const cross = await call("GET", "/api/operator/drivers", { cookie: dCookie });
check("driver blocked from operator API", cross.status === 401);

// 7. change password → old cookie revoked, new cookie works ------------------
const changed = await call("POST", "/api/auth/change-password", {
  cookie: dCookie,
  body: { currentPassword: tempPassword, newPassword },
});
check("change password", changed.status === 200, JSON.stringify(changed.data));
const dCookie2 = changed.cookie;
const stale = await ping(dCookie);
check("pre-change cookie revoked after password change", stale.status === 401);
const okPing = await ping(dCookie2);
check("broadcast works after password change", okPing.status === 200, JSON.stringify(okPing.data));

// 8. operator unassigns the bus → session revoked; re-login → 403 no vehicle -
const unassigned = await call("PATCH", "/api/operator/drivers", {
  cookie: oCookie,
  body: { driverId, vehicleId: null },
});
check("operator unassigns bus", unassigned.status === 200 && unassigned.data.driver?.vehicle_label == null);
const revokedPing = await ping(dCookie2);
check("old session revoked by reassignment", revokedPing.status === 401);
const relogin = await call("POST", "/api/auth/login", {
  body: { email, password: newPassword },
});
const noVehicle = await ping(relogin.cookie);
check(
  "signed-in but no bus → 403 no_vehicle_assigned",
  noVehicle.status === 403 && noVehicle.data.error === "no_vehicle_assigned",
  JSON.stringify(noVehicle.data)
);

// 9. operator resets the password → temp handed back once --------------------
const reset = await call("PATCH", "/api/operator/drivers", {
  cookie: oCookie,
  body: { driverId, resetPassword: true },
});
const resetTemp = reset.data.handover?.temporaryPassword;
check(
  "password reset returns new temporary password",
  reset.status === 200 && typeof resetTemp === "string" && resetTemp.length >= 12
);
const oldPwLogin = await call("POST", "/api/auth/login", {
  body: { email, password: newPassword },
});
check("old password no longer works after reset", oldPwLogin.status === 401);
const tempLogin = await call("POST", "/api/auth/login", {
  body: { email, password: resetTemp },
});
check("driver signs in with reset temporary password", tempLogin.status === 200);

// 10. deactivate → login blocked; reactivate → login works --------------------
const off = await call("PATCH", "/api/operator/drivers", {
  cookie: oCookie,
  body: { driverId, active: false },
});
check("operator deactivates driver", off.status === 200 && off.data.driver?.active === false);
const offLogin = await call("POST", "/api/auth/login", {
  body: { email, password: resetTemp },
});
check("deactivated driver cannot sign in", offLogin.status === 401);
const offPing = await ping(tempLogin.cookie);
check("deactivated driver's live session revoked", offPing.status === 401);

const on = await call("PATCH", "/api/operator/drivers", {
  cookie: oCookie,
  body: { driverId, active: true },
});
check("operator reactivates driver", on.status === 200 && on.data.driver?.active === true);
const onLogin = await call("POST", "/api/auth/login", {
  body: { email, password: resetTemp },
});
check("reactivated driver can sign in again", onLogin.status === 200);

// cleanup: leave the test account deactivated (never hard-deleted)
await call("PATCH", "/api/operator/drivers", {
  cookie: oCookie,
  body: { driverId, active: false },
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
