// Leaders Secret Santa: one group link, each leader claims their name with a PIN
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const DB = process.env.DATABASE_URL || '';
const pool = new Pool({ connectionString: DB, ssl: /\.render\.com/.test(DB) ? { rejectUnauthorized: false } : false });
const ADMIN = process.env.ADMIN_PASSWORD || '';
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const MAX_FAILS = 5;

const blank = () => ({ event: 'Leaders Secret Santa 2026', budget: '', date: '', note: '', people: [], ex: [], pairs: null, drawnAt: null });

async function init() {
  await pool.query('create table if not exists santa (id int primary key, data jsonb not null)');
  await pool.query('insert into santa values (1, $1) on conflict do nothing', [JSON.stringify(blank())]);
}
const read = async () => (await pool.query('select data from santa where id = 1')).rows[0].data;

// Run fn on the state inside a locked transaction; always saves what fn changed
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const d = (await c.query('select data from santa where id = 1 for update')).rows[0].data;
    const out = await fn(d);
    await c.query('update santa set data = $1 where id = 1', [JSON.stringify(d)]);
    await c.query('commit');
    return out;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}

const hashPin = (pin, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(pin, salt, 32).toString('hex') });
const checkPin = (pin, p) => {
  const a = Buffer.from(hashPin(pin, p.salt).hash, 'hex'), b = Buffer.from(p.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
// Organizer password: ADMIN_PASSWORD if set, otherwise the one chosen on the first visit to /admin
const isAdmin = (req, d) => {
  const given = String(req.headers['x-admin'] || '');
  if (ADMIN) {
    const got = Buffer.from(given), want = Buffer.from(ADMIN);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  return !!(d.admin && given && checkPin(given, d.admin));
};
const info = d => ({ event: d.event, budget: d.budget, date: d.date, note: d.note, drawn: !!d.pairs });
const clean = (s, n) => String(s ?? '').trim().slice(0, n);

function drawPairs(d) {
  const ids = d.people.map(p => p.id);
  const byName = Object.fromEntries(d.people.map(p => [p.name, p.id]));
  const ex = d.ex.map(([a, b]) => [byName[a], byName[b]]).filter(([a, b]) => a && b);
  const bad = (a, b) => ex.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  for (let t = 0; t < 20000; t++) {
    const s = ids.slice();
    for (let i = s.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [s[i], s[j]] = [s[j], s[i]]; }
    const pairs = Object.fromEntries(s.map((g, i) => [g, s[(i + 1) % s.length]]));
    if (!Object.entries(pairs).some(([g, r]) => bad(g, r))) return pairs;
  }
  return null;
}

const routes = {
  'GET /api/state': async () => {
    const d = await read();
    return [200, { ...info(d), people: d.people.map(p => ({ id: p.id, name: p.name, claimed: !!p.pin })) }];
  },

  // A leader claims their name (first time sets the PIN) or signs back in
  'POST /api/me': async (b) => tx(d => {
    const p = d.people.find(x => x.id === b.id);
    if (!p) return [404, { error: 'That name is no longer on the list. Refresh the page.' }];
    const pin = String(b.pin || '');
    if (!/^\d{4}$/.test(pin)) return [400, { error: 'The PIN must be 4 digits.' }];
    if ((p.fails || 0) >= MAX_FAILS) return [423, { error: 'Too many wrong PINs. Ask the organizer to reset your name.' }];
    if (!p.pin) p.pin = hashPin(pin);
    else if (!checkPin(pin, p.pin)) {
      p.fails = (p.fails || 0) + 1;
      const left = MAX_FAILS - p.fails;
      return [401, { error: left > 0 ? `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong PINs. Ask the organizer to reset your name.' }];
    }
    p.fails = 0;
    if (typeof b.wish === 'string') p.wish = clean(b.wish, 400);
    const r = d.pairs && d.people.find(x => x.id === d.pairs[p.id]);
    return [200, { ...info(d), me: { id: p.id, name: p.name, wish: p.wish || '' }, match: r ? { name: r.name, wish: r.wish || '' } : null }];
  }),

  'GET /api/admin/status': async () => {
    const d = await read();
    return [200, { needsPassword: !ADMIN && !d.admin }];
  },

  // First visit only: the organizer picks the password
  'POST /api/admin/init': async (b) => tx(d => {
    if (ADMIN || d.admin) return [409, { error: 'The organizer password is already set.' }];
    const pw = String(b.password || '');
    if (pw.length < 8) return [400, { error: 'Use at least 8 characters.' }];
    d.admin = hashPin(pw);
    return [200, { ok: true }];
  }),

  'GET /api/admin': async (b, req, url) => {
    const d = await read();
    const peek = url.searchParams.get('peek') === '1';
    const name = id => (d.people.find(p => p.id === id) || {}).name;
    return [200, {
      ...info(d), ex: d.ex, drawnAt: d.drawnAt,
      people: d.people.map(p => ({ id: p.id, name: p.name, claimed: !!p.pin, locked: (p.fails || 0) >= MAX_FAILS, wish: !!p.wish })),
      pairs: peek && d.pairs ? Object.entries(d.pairs).map(([g, r]) => [name(g), name(r)]) : null
    }];
  },

  'POST /api/admin/setup': async (b) => tx(d => {
    const names = [...new Set((b.names || []).map(n => clean(n, 60)).filter(Boolean))].slice(0, 200);
    const before = d.people.map(p => p.name).sort().join('\n');
    const keep = Object.fromEntries(d.people.map(p => [p.name, p]));
    d.people = names.map(n => keep[n] || { id: crypto.randomBytes(6).toString('hex'), name: n });
    d.event = clean(b.event, 80) || 'Secret Santa';
    d.budget = clean(b.budget, 40); d.date = clean(b.date, 80); d.note = clean(b.note, 200);
    d.ex = (b.ex || []).map(([x, y]) => [clean(x, 60), clean(y, 60)])
      .filter(([x, y]) => x !== y && names.includes(x) && names.includes(y));
    let note = '';
    if (d.pairs && d.people.map(p => p.name).sort().join('\n') !== before) { d.pairs = null; d.drawnAt = null; note = 'The list changed, so the old draw was cancelled. Draw again.'; }
    return [200, { ok: true, note }];
  }),

  'POST /api/admin/draw': async () => tx(d => {
    if (d.people.length < 3) return [400, { error: 'Add at least 3 names first.' }];
    const pairs = drawPairs(d);
    if (!pairs) return [400, { error: "No draw fits all the 'don't pair' rules. Remove one and try again." }];
    d.pairs = pairs; d.drawnAt = new Date().toISOString();
    return [200, { ok: true }];
  }),

  'POST /api/admin/reset': async (b) => tx(d => {
    const p = d.people.find(x => x.id === b.id);
    if (!p) return [404, { error: 'Not found' }];
    delete p.pin; p.fails = 0;
    return [200, { ok: true }];
  })
};

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/admin')) return send(res, 200, PAGE, 'text/html; charset=utf-8');
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(res, 404, { error: 'Not found' });
    const open = ['/api/admin/status', '/api/admin/init'].includes(url.pathname);
    if (url.pathname.startsWith('/api/admin') && !open && !isAdmin(req, await read())) return send(res, 401, { error: 'Wrong organizer password.' });
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 100000) return send(res, 413, { error: 'Too large' }); }
    const body = raw ? JSON.parse(raw) : {};
    const [code, out] = await route(body, req, url);
    send(res, code, out);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Something went wrong. Try again in a moment.' });
  }
}).listen(process.env.PORT || 3000, async () => {
  await init();
  console.log('Secret Santa running on port', process.env.PORT || 3000);
});
