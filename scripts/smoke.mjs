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

// 6. public live feed + schedule/history ETA engine
const rider = { lat: 27.7062, lng: 85.3165 };
const liveRes = await fetch(
  `${BASE}/api/live?lat=${rider.lat}&lng=${rider.lng}`
);
const live = await liveRes.json();
const bus = (live.buses || []).find((b) => b.label === "BUS-01");
check("public live feed shows BUS-01", !!bus, bus ? `${bus.lat},${bus.lng}` : "");
check(
  "live feed returns ETA for nearby bus",
  !!bus &&
    typeof bus.etaMinutes === "number" &&
    Number.isFinite(bus.etaMinutes) &&
    typeof bus.etaSource === "string",
  bus ? `${bus.etaMinutes} min via ${bus.etaSource}` : ""
);

if (bus) {
  const etaRes = await fetch(
    `${BASE}/api/eta?lat=${rider.lat}&lng=${rider.lng}&vehicleId=${bus.vehicleId}`
  );
  const eta = await etaRes.json();
  check(
    "ETA endpoint for one bus",
    etaRes.ok &&
      eta.bus &&
      eta.bus.vehicleId === bus.vehicleId &&
      typeof eta.bus.etaMinutes === "number",
    eta.bus ? `${eta.bus.etaMinutes} min` : JSON.stringify(eta)
  );
}

// offline recorder assets
for (const path of ["/offline-driver.html", "/offline-driver.js"]) {
  const res = await fetch(BASE + path);
  check(`offline asset ${path}`, res.status === 200, String(res.status));
}

// 7. operator login + tenant view
const op = await login("operator@transport.app", "transport123");
check("operator login", op.status === 200 && op.data.role === "operator");
const oCookie = { Cookie: op.cookie };

// fares + tickets
const faresRes = await fetch(BASE + "/api/fares");
const faresData = await faresRes.json();
const single = (faresData.fares || []).find((f) => f.code === "SINGLE");
check(
  "public fares include seeded SINGLE product",
  faresRes.status === 200 && !!single && single.price > 0,
  single ? `${single.price} ${single.currency}` : JSON.stringify(faresData)
);

if (single) {
  const issueRes = await fetch(BASE + "/api/tickets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      productId: single.id,
      holderName: "Smoke Test",
      price: 1, // must be ignored — price comes from the active product
    }),
  });
  const issueData = await issueRes.json();
  const ticket = issueData.ticket;
  check(
    "issue ticket uses product price",
    issueRes.status === 201 &&
      !!ticket &&
      ticket.price === single.price &&
      ticket.status === "active",
    ticket ? `${ticket.code} ${ticket.price}` : JSON.stringify(issueData)
  );

  if (ticket) {
    const lookupRes = await fetch(
      `${BASE}/api/tickets?code=${encodeURIComponent(ticket.code)}`
    );
    const lookup = await lookupRes.json();
    check(
      "public ticket lookup returns active ticket",
      lookupRes.status === 200 && lookup.ticket?.status === "active"
    );

    const validateRes = await fetch(BASE + "/api/tickets/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...dCookie },
      body: JSON.stringify({ code: ticket.code }),
    });
    const validated = await validateRes.json();
    check(
      "driver validates ticket",
      validateRes.status === 200 &&
        validated.ok === true &&
        validated.ticket?.status === "used",
      validated.ticket ? validated.ticket.status : JSON.stringify(validated)
    );

    const reuseRes = await fetch(BASE + "/api/tickets/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...dCookie },
      body: JSON.stringify({ code: ticket.code }),
    });
    check("used ticket is rejected", reuseRes.status === 409);
  }
}

const opFaresRes = await fetch(BASE + "/api/operator/fares", {
  headers: oCookie,
});
const opFares = await opFaresRes.json();
check(
  "operator fare list",
  opFaresRes.status === 200 &&
    Array.isArray(opFares.fares) &&
    opFares.fares.length >= 3
);

const opTicketsRes = await fetch(BASE + "/api/operator/tickets", {
  headers: oCookie,
});
const opTickets = await opTicketsRes.json();
check(
  "operator tickets + stats",
  opTicketsRes.status === 200 &&
    Array.isArray(opTickets.tickets) &&
    opTickets.stats &&
    opTickets.stats.issued24h >= 1,
  JSON.stringify(opTickets.stats)
);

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
