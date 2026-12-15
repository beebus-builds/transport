const BASE = "http://localhost:3100";
function pickCookie(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : null;
}
const loginRes = await fetch(BASE + "/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "driver1@transport.app", password: "transport123" }),
});
const cookie = pickCookie(loginRes);
console.log("login", loginRes.status, cookie ? "cookie ok" : "NO COOKIE");

const res = await fetch(BASE + "/api/positions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    lat: 27.7172,
    lng: 85.324,
    accuracy: 5,
    seq: 999002,
    tripId: null,
    ts: Date.now(),
  }),
});
console.log("position", res.status, await res.text());
