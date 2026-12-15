const BASE = process.env.BASE || "http://localhost:3011";

function pickCookie(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : null;
}

async function login(email, password) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, data: await res.json(), cookie: pickCookie(res) };
}

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
}

// 1. driver login
const drv = await login("driver1@transport.app", "transport123");
check("driver login", drv.status === 200 && drv.data.role === "driver", JSON.stringify(drv.data));
const dCookie = { Cookie: drv.cookie };

// 2. bad password
const bad = await login("driver1@transport.app", "wrong");
check("reject bad password", bad.status === 401);

// 3. start shift
const shiftRes = await fetch(BASE + "/api/shift", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...dCookie },
  body: JSON.stringify({ action: "start" }),
});
const shift = await shiftRes.json();
check("start shift", shiftRes.status === 200 && !!shift.tripId, shift.tripId ?? "");

// 4. post positions
const coords = [
  [27.7172, 85.324],
  [27.7176, 85.3248],
  [27.7181, 85.3255],
];
let posted = 0;
for (let i = 0; i < coords.length; i++) {
  const res = await fetch(BASE + "/api/positions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...dCookie },
    body: JSON.stringify({
      lat: coords[i][0],
      lng: coords[i][1],
      accuracy: 6,
      seq: i + 1,
      tripId: shift.tripId,
      ts: Date.now(),
    }),
  });
  if (res.ok) posted++;
}
check("ingest positions", posted === coords.length, `${posted}/${coords.length}`);

// 5. unauthorized ingest
const unauth = await fetch(BASE + "/api/positions", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ lat: 1, lng: 1 }),
});
check("reject anonymous ingest", unauth.status === 401);

// 6. public live feed
const liveRes = await fetch(BASE + "/api/live");
const live = await liveRes.json();
const bus = (live.buses || []).find((b) => b.label === "BUS-01");
check("public live feed shows BUS-01", !!bus, bus ? `${bus.lat},${bus.lng}` : "");

// 7. operator login + tenant view
const op = await login("operator@transport.app", "transport123");
check("operator login", op.status === 200 && op.data.role === "operator");
const oCookie = { Cookie: op.cookie };

const vehRes = await fetch(BASE + "/api/operator/vehicles", { headers: oCookie });
const veh = await vehRes.json();
const v1 = (veh.vehicles || []).find((v) => v.label === "BUS-01");
check(
  "operator sees BUS-01 with position + driver",
  !!v1 && v1.lat != null && !!v1.driver_name,
  v1 ? `${v1.driver_name} @ ${v1.lat},${v1.lng}` : ""
);

const statRes = await fetch(BASE + "/api/operator/stats", { headers: oCookie });
const stats = await statRes.json();
check("operator stats", statRes.status === 200 && stats.vehicles >= 3, JSON.stringify(stats));

// 8. driver cannot read operator API
const cross = await fetch(BASE + "/api/operator/vehicles", { headers: dCookie });
check("driver blocked from operator API", cross.status === 401);

// 9. pages render (login/driver legitimately redirect a signed-in operator)
for (const path of ["/", "/login", "/commuter", "/driver", "/operator"]) {
  const res = await fetch(BASE + path, { headers: oCookie, redirect: "manual" });
  check(
    `page ${path}`,
    res.status === 200 || res.status === 302 || res.status === 307,
    String(res.status)
  );
}

// 10. end shift
const endRes = await fetch(BASE + "/api/shift", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...dCookie },
  body: JSON.stringify({ action: "stop", tripId: shift.tripId }),
});
check("end shift", endRes.status === 200);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
