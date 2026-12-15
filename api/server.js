// Zero-dependency ingest + live API.
// Run:  node api/server.js
// Then: http://localhost:8787/driver/  and  http://localhost:8787/operator/
//
// In-memory store for the proof. Swap for Postgres (see db/schema.sql) later.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8787;
const ROOT = path.resolve(__dirname, '..');

const live = new Map();   // driverId -> latest position
const history = [];       // ring buffer, last N pings
let bytesIn = 0;
let pings = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function json(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  // ---- ingest: driver phone posts here -------------------------------------
  if (url.pathname === '/api/ingest' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { chunks.push(c); size += c.length; });
    req.on('end', () => {
      bytesIn += size;
      pings++;
      let p;
      try {
        p = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return json(res, 400, { ok: false, error: 'bad json' });
      }
      const rec = {
        driverId: String(p.d || 'unknown').slice(0, 32),
        tripId: String(p.t || '').slice(0, 32),
        lat: Number(p.a),
        lng: Number(p.o),
        ts: Number(p.s) || Date.now(),
        seq: Number(p.q) || 0,
        receivedAt: Date.now(),
      };
      if (!Number.isFinite(rec.lat) || !Number.isFinite(rec.lng)) {
        return json(res, 400, { ok: false, error: 'bad coords' });
      }
      live.set(rec.driverId, rec);
      history.push(rec);
      if (history.length > 20000) history.shift();
      json(res, 200, { ok: true });
    });
    return;
  }

  // ---- live positions ------------------------------------------------------
  if (url.pathname === '/api/live') {
    return json(res, 200, {
      now: Date.now(),
      bytesIn,
      pings,
      buses: [...live.values()],
    });
  }

  // ---- data-cost proof -----------------------------------------------------
  if (url.pathname === '/api/stats') {
    const avg = pings ? bytesIn / pings : 0;
    return json(res, 200, {
      pings,
      bytesIn,
      avgBytesPerPing: Math.round(avg),
      // 8h shift, 1 ping / 10s, +~250B request overhead each
      perShiftKB: +(((avg + 250) * (8 * 3600 / 10)) / 1024).toFixed(1),
      perMonthMB: +(((avg + 250) * (8 * 3600 / 10) * 22) / 1024 / 1024).toFixed(2),
    });
  }

  // ---- static files --------------------------------------------------------
  let p = decodeURIComponent(url.pathname);
  if (p === '/') { res.writeHead(302, { Location: '/driver/' }); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';

  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  transport running');
  console.log('  -----------------');
  console.log('  driver    http://localhost:' + PORT + '/driver/');
  console.log('  operator  http://localhost:' + PORT + '/operator/');
  console.log('  commuter  http://localhost:' + PORT + '/commuter/');
  console.log('  stats     http://localhost:' + PORT + '/api/stats');
  console.log('');
});
