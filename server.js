// Windrose EFB server: serves the web app and proxies live aviation data.
// Zero runtime dependencies besides Leaflet (served from node_modules).
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { execFileSync } = require('child_process');

const PORT = Number(process.env.PORT) || 8080;
const TLS_PORT = Number(process.env.TLS_PORT) || PORT + 363; // 8443 by default
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const LEAFLET = path.join(ROOT, 'node_modules', 'leaflet', 'dist');
const UA = 'WindroseEFB/0.1';
fs.mkdirSync(DATA, { recursive: true });

// ---------- helpers ----------
async function get(url, opts) {
  opts = opts || {};
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), opts.timeout || 25000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctl.signal });
    if (r.status === 204) return opts.type === 'json' ? [] : '';
    if (!r.ok) throw new Error('Upstream ' + r.status + ' from ' + new URL(url).host);
    if (opts.type === 'buffer') return Buffer.from(await r.arrayBuffer());
    if (opts.type === 'text') return await r.text();
    return await r.json();
  } finally { clearTimeout(t); }
}

const cache = new Map();
// Cache with TTL, in-flight de-duplication, and stale data if upstream fails.
function cached(key, ttlMs, fn) {
  const now = Date.now();
  let e = cache.get(key);
  if (e && e.val !== undefined && now - e.at < ttlMs) return Promise.resolve(e.val);
  if (e && e.pending) return e.pending;
  if (!e) { e = {}; cache.set(key, e); }
  e.pending = fn().then(v => { e.val = v; e.at = Date.now(); e.pending = null; return v; })
    .catch(err => { e.pending = null; if (e.val !== undefined) return e.val; cache.delete(key); throw err; });
  if (cache.size > 600) { for (const k of cache.keys()) { cache.delete(k); if (cache.size < 400) break; } }
  return e.pending;
}

function parseCSV(text, onRow) {
  const rows = []; let row = [], f = '', q = false;
  const emit = r => { if (onRow) onRow(r); else rows.push(r); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); emit(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); emit(row); }
  return rows;
}
const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);

// ---------- geodesy ----------
const R_NM = 3440.065, D2R = Math.PI / 180;
function distNm(a, b) {
  const dLat = (b.lat - a.lat) * D2R, dLon = (b.lon - a.lon) * D2R;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}
function bearing(a, b) {
  const y = Math.sin((b.lon - a.lon) * D2R) * Math.cos(b.lat * D2R);
  const x = Math.cos(a.lat * D2R) * Math.sin(b.lat * D2R) - Math.sin(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.cos((b.lon - a.lon) * D2R);
  return (Math.atan2(y, x) / D2R + 360) % 360;
}
function interp(a, b, f) { // great-circle intermediate point
  const d = distNm(a, b) / R_NM;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(a.lat * D2R) * Math.cos(a.lon * D2R) + B * Math.cos(b.lat * D2R) * Math.cos(b.lon * D2R);
  const y = A * Math.cos(a.lat * D2R) * Math.sin(a.lon * D2R) + B * Math.cos(b.lat * D2R) * Math.sin(b.lon * D2R);
  const z = A * Math.sin(a.lat * D2R) + B * Math.sin(b.lat * D2R);
  return { lat: Math.atan2(z, Math.sqrt(x * x + y * y)) / D2R, lon: Math.atan2(y, x) / D2R };
}

// ---------- static aeronautical database (OurAirports, refreshed weekly) ----------
const db = { airports: [], byId: new Map(), runways: new Map(), freqs: new Map(), navaids: [], navById: new Map(), ready: false };
async function csvFile(name, each) {
  const file = path.join(DATA, name + '.csv');
  let fresh = false;
  try { fresh = Date.now() - fs.statSync(file).mtimeMs < 7 * 864e5; } catch (e) {}
  if (!fresh) {
    try {
      const txt = await get('https://davidmegginson.github.io/ourairports-data/' + name + '.csv', { type: 'text', timeout: 120000 });
      fs.writeFileSync(file, txt);
    } catch (e) { if (!fs.existsSync(file)) throw e; }
  }
  let ix = null;
  parseCSV(fs.readFileSync(file, 'utf8'), row => {
    if (!ix) { ix = {}; row.forEach((h, i) => ix[h] = i); return; }
    each(row, ix);
  });
}
const TYPE_RANK = { large_airport: 0, medium_airport: 1, small_airport: 2, seaplane_base: 3, heliport: 4, balloonport: 5 };
async function loadDb() {
  // One file at a time, row by row, to keep peak memory low on small hosts.
  await csvFile('airports', (row, ix) => { const a = { ix };
    const type = row[a.ix.type];
    if (type === 'closed' || !(type in TYPE_RANK)) return;
    const ap = {
      id: row[a.ix.ident], type, rank: TYPE_RANK[type], name: row[a.ix.name],
      lat: num(row[a.ix.latitude_deg]), lon: num(row[a.ix.longitude_deg]), elev: num(row[a.ix.elevation_ft]),
      country: row[a.ix.iso_country], region: row[a.ix.iso_region], city: row[a.ix.municipality],
      icao: row[a.ix.icao_code] || row[a.ix.gps_code] || '', iata: row[a.ix.iata_code] || '', local: row[a.ix.local_code] || ''
    };
    if (ap.lat == null || ap.lon == null) return;
    ap.search = (ap.name + ' ' + ap.city).toUpperCase();
    db.airports.push(ap);
    for (const k of [ap.id, ap.icao, ap.local, ap.iata]) if (k && !db.byId.has(k)) db.byId.set(k, ap);
  });
  // ICAO/ident keys take priority over IATA/local aliases
  for (const ap of db.airports) { db.byId.set(ap.id, ap); }
  for (const ap of db.airports) { if (ap.icao && ap.rank <= (db.byId.get(ap.icao) || ap).rank) db.byId.set(ap.icao, ap); }
  await csvFile('runways', (row, ix) => { const r = { ix };
    if (row[r.ix.closed] === '1' || !db.byId.has(row[r.ix.airport_ident])) return;
    const k = row[r.ix.airport_ident];
    if (!db.runways.has(k)) db.runways.set(k, []);
    db.runways.get(k).push({
      len: num(row[r.ix.length_ft]), wid: num(row[r.ix.width_ft]), surface: row[r.ix.surface], lighted: row[r.ix.lighted] === '1',
      le: row[r.ix.le_ident], leHdg: num(row[r.ix.le_heading_degT]), he: row[r.ix.he_ident], heHdg: num(row[r.ix.he_heading_degT])
    });
  });
  await csvFile('airport-frequencies', (row, ix) => { const f = { ix };
    const k = row[f.ix.airport_ident];
    if (!db.freqs.has(k)) db.freqs.set(k, []);
    db.freqs.get(k).push({ type: row[f.ix.type], desc: row[f.ix.description], mhz: num(row[f.ix.frequency_mhz]) });
  });
  await csvFile('navaids', (row, ix) => { const n = { ix };
    const nv = {
      id: row[n.ix.ident], name: row[n.ix.name], type: row[n.ix.type], khz: num(row[n.ix.frequency_khz]),
      lat: num(row[n.ix.latitude_deg]), lon: num(row[n.ix.longitude_deg]), magVar: num(row[n.ix.magnetic_variation_deg])
    };
    if (nv.lat == null || nv.lon == null) return;
    db.navaids.push(nv);
    if (!db.navById.has(nv.id)) db.navById.set(nv.id, []);
    db.navById.get(nv.id).push(nv);
  });
  db.ready = true;
  console.log('Database ready: ' + db.airports.length + ' airports, ' + db.navaids.length + ' navaids');
}
const pubAirport = ap => ({ id: ap.id, type: ap.type, name: ap.name, lat: ap.lat, lon: ap.lon, elev: ap.elev, city: ap.city, region: ap.region, country: ap.country, icao: ap.icao, iata: ap.iata, local: ap.local });
function findAirport(id) { return db.byId.get(String(id || '').toUpperCase().trim()); }
function nearest(list, p) { let best = null, bd = Infinity; for (const x of list) { const d = distNm(p, x); if (d < bd) { bd = d; best = x; } } return best; }
function magVarAt(p) { // East positive; approximated from the nearest navaid that publishes one
  let best = null, bd = Infinity;
  for (const n of db.navaids) {
    if (n.magVar == null) continue;
    const dl = Math.abs(n.lat - p.lat) + Math.abs(n.lon - p.lon) * Math.cos(p.lat * D2R);
    if (dl < bd) { bd = dl; best = n; }
  }
  return best ? best.magVar : 0;
}

// ---------- FAA terminal procedures (d-TPP) ----------
let plates = { cycle: null, byId: null, loading: null };
function cycleFor(t) {
  const step = 28 * 864e5; let d = Date.UTC(2025, 0, 23, 9, 1), yr = 2025, n = 1;
  while (d + step <= t) { d += step; const y = new Date(d).getUTCFullYear(); if (y !== yr) { yr = y; n = 1; } else n++; }
  return String(yr % 100).padStart(2, '0') + String(n).padStart(2, '0');
}
async function loadPlates() {
  const tries = [cycleFor(Date.now()), cycleFor(Date.now() - 28 * 864e5)];
  for (const cycle of tries) {
    const file = path.join(DATA, 'plates-' + cycle + '.json');
    try {
      if (!fs.existsSync(file)) {
        const xml = await get('https://aeronav.faa.gov/d-tpp/' + cycle + '/xml_data/d-TPP_Metafile.xml', { type: 'text', timeout: 180000 });
        const out = {};
        const apRe = /<airport_name ([^>]*)>([\s\S]*?)<\/airport_name>/g; let m;
        while ((m = apRe.exec(xml))) {
          const faa = (/apt_ident="([^"]*)"/.exec(m[1]) || [])[1], icao = (/icao_ident="([^"]*)"/.exec(m[1]) || [])[1];
          const recs = []; const recRe = /<record>([\s\S]*?)<\/record>/g; let r;
          while ((r = recRe.exec(m[2]))) {
            const tag = t => ((new RegExp('<' + t + '>([^<]*)</' + t + '>').exec(r[1]) || [])[1] || '').trim();
            if (tag('useraction') === 'D' || !tag('pdf_name')) continue;
            recs.push([tag('chart_code'), tag('chart_name').replace(/&amp;/g, '&'), tag('pdf_name')]);
          }
          if (faa) out[faa] = recs;
          if (icao) out[icao] = recs;
        }
        if (!Object.keys(out).length) throw new Error('empty plate index');
        fs.writeFileSync(file, JSON.stringify(out));
      }
      plates.byId = JSON.parse(fs.readFileSync(file, 'utf8')); plates.cycle = cycle;
      console.log('FAA procedures cycle ' + cycle + ' ready');
      return;
    } catch (e) { console.warn('Plates cycle ' + cycle + ' unavailable: ' + e.message); }
  }
}

// ---------- live weather ----------
const AWC = 'https://aviationweather.gov/api/data/';
function loadMetars() {
  return cached('metars', 3 * 60e3, async () => {
    const gz = await get('https://aviationweather.gov/data/cache/metars.cache.csv.gz', { type: 'buffer', timeout: 40000 });
    const rows = parseCSV(zlib.gunzipSync(gz).toString('utf8'));
    let hi = rows.findIndex(r => r[0] === 'raw_text');
    const head = rows[hi]; const ix = n => head.indexOf(n);
    const c = { raw: ix('raw_text'), id: ix('station_id'), time: ix('observation_time'), lat: ix('latitude'), lon: ix('longitude'), temp: ix('temp_c'), dewp: ix('dewpoint_c'), wdir: ix('wind_dir_degrees'), wspd: ix('wind_speed_kt'), gust: ix('wind_gust_kt'), vis: ix('visibility_statute_mi'), altim: ix('altim_in_hg'), wx: ix('wx_string'), cat: ix('flight_category') };
    const list = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i]; const lat = num(r[c.lat]), lon = num(r[c.lon]);
      if (lat == null || lon == null || !r[c.id]) continue;
      list.push({ id: r[c.id], raw: r[c.raw], time: r[c.time], lat, lon, temp: num(r[c.temp]), dewp: num(r[c.dewp]), wdir: r[c.wdir], wspd: num(r[c.wspd]), gust: num(r[c.gust]), vis: r[c.vis], altim: num(r[c.altim]), wx: r[c.wx], cat: r[c.cat] || '' });
    }
    return { at: Date.now(), list };
  });
}
function parseBbox(q) { // "south,west,north,east"
  const p = String(q || '').split(',').map(Number);
  if (p.length !== 4 || p.some(isNaN)) throw httpErr(400, 'bbox must be south,west,north,east');
  return { s: p[0], w: p[1], n: p[2], e: p[3] };
}
const inBox = (b, o) => o.lat >= b.s && o.lat <= b.n && (b.w <= b.e ? (o.lon >= b.w && o.lon <= b.e) : (o.lon >= b.w || o.lon <= b.e));
function thin(list, max) { if (list.length <= max) return list; const step = list.length / max, out = []; for (let i = 0; i < max; i++) out.push(list[Math.floor(i * step)]); return out; }
function httpErr(status, msg) { const e = new Error(msg); e.status = status; return e; }

// ---------- flight planning ----------
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150];
function levelFor(altFt) {
  const p = 1013.25 * Math.pow(1 - Math.min(altFt, 45000) * 0.3048 / 44330.8, 5.2553);
  return LEVELS.reduce((a, b) => Math.abs(b - p) < Math.abs(a - p) ? b : a);
}
async function resolveRoute(text) {
  const toks = String(text || '').toUpperCase().split(/[\s,]+/).filter(t => t && t !== 'DCT');
  if (toks.length < 2) throw httpErr(400, 'Enter at least a departure and a destination');
  if (toks.length > 40) throw httpErr(400, 'Route is limited to 40 waypoints');
  const pts = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], prev = pts[pts.length - 1], ends = i === 0 || i === toks.length - 1;
    let p = null;
    const ll = /^(-?\d{1,2}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)$/.exec(t);
    if (ll && Math.abs(+ll[1]) <= 90 && Math.abs(+ll[2]) <= 180) p = { id: (+ll[1]).toFixed(2) + '/' + (+ll[2]).toFixed(2), kind: 'LAT/LON', name: 'Coordinate', lat: +ll[1], lon: +ll[2] };
    const ap = findAirport(t), navs = db.navById.get(t);
    const asAp = () => ap && { id: t, kind: 'AIRPORT', name: ap.name, lat: ap.lat, lon: ap.lon, elev: ap.elev, apId: ap.id };
    const asNav = () => { if (!navs) return null; const n = prev ? nearest(navs, prev) : navs[0]; return { id: t, kind: n.type, name: n.name, lat: n.lat, lon: n.lon }; };
    if (!p) p = (ends || t.length === 4) ? (asAp() || asNav()) : (asNav() || asAp());
    if (!p && /^[A-Z]{5}$/.test(t)) {
      try {
        const fx = await cached('fix:' + t, 864e5, () => get(AWC + 'fix?ids=' + t + '&format=json', { type: 'json' }));
        if (fx && fx.length) { const f = prev ? nearest(fx, prev) : fx[0]; p = { id: t, kind: 'FIX', name: 'Fix', lat: f.lat, lon: f.lon }; }
      } catch (e) {}
    }
    if (!p) throw httpErr(400, 'Unknown waypoint: ' + t);
    pts.push(p);
  }
  return pts;
}
async function plan(q) {
  const alt = Math.max(0, Math.min(45000, Number(q.alt) || 5500));
  const tas = Math.max(40, Math.min(600, Number(q.tas) || 120));
  const gph = Math.max(0, Number(q.gph) || 0);
  const pts = await resolveRoute(q.route);
  const legs = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    legs.push({ from: a.id, to: b.id, dist: distNm(a, b), tc: bearing(a, b), mid: interp(a, b, 0.5) });
  }
  const total = legs.reduce((s, l) => s + l.dist, 0);
  if (total < 0.5) throw httpErr(400, 'Route has no distance');
  // Winds aloft at each leg midpoint (Open-Meteo model data at the nearest pressure level)
  const lvl = levelFor(alt); let windSrc = 'Open-Meteo ' + lvl + ' hPa', windOk = true;
  try {
    const vars = ['wind_speed_', 'wind_direction_', 'temperature_'].map(v => v + lvl + 'hPa').join(',');
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + legs.map(l => l.mid.lat.toFixed(2)).join(',') + '&longitude=' + legs.map(l => l.mid.lon.toFixed(2)).join(',') + '&hourly=' + vars + '&wind_speed_unit=kn&forecast_days=3&timezone=GMT';
    let w = await cached(url, 20 * 60e3, () => get(url));
    if (!Array.isArray(w)) w = [w];
    const etd = q.etd && !isNaN(Date.parse(q.etd)) ? Date.parse(q.etd) : Date.now();
    legs.forEach((l, i) => {
      const h = w[i].hourly; let k = 0, bd = Infinity;
      h.time.forEach((t, j) => { const d = Math.abs(Date.parse(t + ':00Z') - etd); if (d < bd) { bd = d; k = j; } });
      l.wdir = h['wind_direction_' + lvl + 'hPa'][k]; l.wspd = h['wind_speed_' + lvl + 'hPa'][k]; l.oat = h['temperature_' + lvl + 'hPa'][k];
      if (l.wdir == null || l.wspd == null) { l.wdir = 0; l.wspd = 0; }
    });
  } catch (e) { windOk = false; windSrc = 'unavailable (calm wind assumed)'; legs.forEach(l => { l.wdir = 0; l.wspd = 0; l.oat = null; }); }
  let ete = 0;
  for (const l of legs) {
    const rel = (l.wdir - l.tc) * D2R;
    const s = Math.max(-1, Math.min(1, l.wspd * Math.sin(rel) / tas));
    const wca = Math.asin(s) / D2R;
    l.wca = wca; l.th = (l.tc + wca + 360) % 360;
    l.magVar = magVarAt(l.mid); l.mc = (l.tc - l.magVar + 360) % 360; l.mh = (l.th - l.magVar + 360) % 360;
    l.gs = Math.max(20, tas * Math.cos(wca * D2R) - l.wspd * Math.cos(rel));
    l.ete = l.dist / l.gs * 60; l.fuel = gph * l.ete / 60; ete += l.ete;
  }
  // Terrain profile along the route
  let profile = [], maxTerrain = null;
  try {
    const N = Math.max(20, Math.min(90, Math.round(total / 3)));
    const samples = [];
    for (let i = 0; i <= N; i++) {
      let d = total * i / N, acc = 0, li = 0;
      while (li < legs.length - 1 && acc + legs[li].dist < d) { acc += legs[li].dist; li++; }
      const f = legs[li].dist ? Math.min(1, (d - acc) / legs[li].dist) : 0;
      const p = interp(pts[li], pts[li + 1], f); samples.push({ d, lat: p.lat, lon: p.lon });
    }
    const url = 'https://api.open-meteo.com/v1/elevation?latitude=' + samples.map(s => s.lat.toFixed(3)).join(',') + '&longitude=' + samples.map(s => s.lon.toFixed(3)).join(',');
    const el = await cached(url, 864e5, () => get(url));
    profile = samples.map((s, i) => ({ d: Math.round(s.d * 10) / 10, ft: Math.round(Math.max(0, el.elevation[i]) * 3.28084) }));
    maxTerrain = Math.max.apply(null, profile.map(p => p.ft));
  } catch (e) {}
  return { route: pts.map(p => p.id).join(' '), alt, tas, gph, points: pts, legs, total, ete, fuel: gph * ete / 60, windSrc, windOk, profile, maxTerrain, generated: new Date().toISOString() };
}

// ---------- API routes ----------
const api = {
  async status() { return { db: db.ready, airports: db.airports.length, platesCycle: plates.cycle }; },

  async search(q) {
    const s = String(q.q || '').toUpperCase().trim(); if (!s) return [];
    const out = [];
    for (const ap of db.airports) {
      let score = -1;
      if (ap.id === s || ap.icao === s || ap.iata === s || ap.local === s) score = 0;
      else if (ap.id.startsWith(s) || (ap.icao && ap.icao.startsWith(s))) score = 1;
      else if (s.length >= 3 && ap.search.includes(s)) score = 2;
      if (score >= 0) out.push({ score: score * 10 + ap.rank, ap });
    }
    out.sort((a, b) => a.score - b.score);
    const res = out.slice(0, 25).map(o => Object.assign({ kind: 'airport' }, pubAirport(o.ap)));
    for (const n of (db.navById.get(s) || []).slice(0, 4)) res.push({ kind: 'navaid', id: n.id, name: n.name, type: n.type, lat: n.lat, lon: n.lon });
    return res;
  },

  async airports(q) { // airports inside a map view
    const b = parseBbox(q.bbox), z = Number(q.z) || 8;
    const maxRank = z < 6 ? 0 : z < 8 ? 1 : z < 10 ? 2 : 5;
    const list = db.airports.filter(a => a.rank <= maxRank && inBox(b, a)).sort((a, c) => a.rank - c.rank).slice(0, 250);
    return list.map(a => ({ id: a.id, name: a.name, lat: a.lat, lon: a.lon, rank: a.rank }));
  },

  async airport(q) {
    const ap = findAirport(q.id); if (!ap) throw httpErr(404, 'Airport not found: ' + q.id);
    const p = plates.byId && (plates.byId[ap.icao] || plates.byId[ap.local] || plates.byId[ap.id]);
    return {
      airport: pubAirport(ap), runways: db.runways.get(ap.id) || [], freqs: db.freqs.get(ap.id) || [], magVar: magVarAt(ap),
      plates: p ? p.map(r => ({ code: r[0], name: r[1], url: 'https://aeronav.faa.gov/d-tpp/' + plates.cycle + '/' + r[2] })) : [],
      platesCycle: plates.cycle
    };
  },

  async wx(q) { // METAR + TAF for one airport, falling back to the nearest reporting station
    const id = String(q.id || '').toUpperCase().trim(); const ap = findAirport(id);
    let station = (ap && ap.icao) || id, nearestNote = null;
    if (!/^[A-Z0-9]{3,4}$/.test(station)) throw httpErr(400, 'Bad station id');
    const fetchWx = st => cached('wx:' + st, 2 * 60e3, async () => {
      const [m, t] = await Promise.all([get(AWC + 'metar?ids=' + st + '&format=json', { type: 'json' }), get(AWC + 'taf?ids=' + st + '&format=json', { type: 'json' })]);
      return { metar: (m && m[0]) || null, taf: (t && t[0]) || null };
    });
    let r = await fetchWx(station);
    if (!r.metar && ap) {
      const all = (await loadMetars()).list; let best = null, bd = 60;
      for (const m of all) { if (Math.abs(m.lat - ap.lat) > 1.2) continue; const d = distNm(ap, m); if (d < bd) { bd = d; best = m; } }
      if (best) { station = best.id; nearestNote = Math.round(bd) + ' nm from ' + (ap.icao || ap.id); r = await fetchWx(station); }
    }
    return { station, nearestNote, metar: r.metar, taf: r.taf };
  },

  async metars(q) {
    const b = parseBbox(q.bbox); const m = await loadMetars();
    return { at: m.at, stations: thin(m.list.filter(o => inBox(b, o)), 350) };
  },

  async hazards() {
    return cached('hazards', 5 * 60e3, async () => {
      const [sig, gair] = await Promise.all([get(AWC + 'airsigmet?format=json', { type: 'json' }).catch(() => []), get(AWC + 'gairmet?format=json', { type: 'json' }).catch(() => [])]);
      const out = [];
      for (const s of sig || []) {
        if (!s.coords || s.coords.length < 3) continue;
        out.push({ kind: s.airSigmetType || 'SIGMET', hazard: s.hazard || '', label: (s.seriesId || '') + ' ' + (s.hazard || ''), raw: s.rawAirSigmet || '', from: s.validTimeFrom, to: s.validTimeTo, coords: s.coords.map(c => [+c.lat, +c.lon]) });
      }
      const g = (gair || []).filter(x => x.geometryType === 'AREA' && x.coords && x.coords.length >= 3);
      const minHr = g.length ? Math.min.apply(null, g.map(x => x.forecastHour)) : 0;
      for (const x of g) {
        if (x.forecastHour !== minHr) continue;
        out.push({ kind: 'G-AIRMET', hazard: x.hazard || '', label: 'G-AIRMET ' + (x.product || '') + ' ' + (x.hazard || ''), raw: [x.hazard, x.severity ? 'Severity ' + x.severity : '', x.base ? 'Base ' + x.base : '', x.top ? 'Top ' + x.top : '', x.due_to || '', 'Valid ' + x.validTime].filter(Boolean).join(' · '), coords: x.coords.map(c => [+c.lat, +c.lon]) });
      }
      return out;
    });
  },

  async tfrs() {
    return cached('tfrs', 10 * 60e3, async () => {
      const [geo, list] = await Promise.all([
        get('https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=TFR:V_TFR_LOC&outputFormat=application/json', { timeout: 40000 }),
        get('https://tfr.faa.gov/tfrapi/exportTfrList').catch(() => [])
      ]);
      const info = {}; for (const t of list || []) info[t.notam_id] = t;
      const out = [];
      for (const f of geo.features || []) {
        if (!f.geometry) continue;
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
        const key = String(f.properties.NOTAM_KEY || ''), nid = key.split('-')[0], i = info[nid] || {};
        for (const poly of polys) out.push({ id: nid, title: f.properties.TITLE || '', type: i.type || f.properties.LEGAL || '', desc: i.description || '', coords: poly[0].map(c => [Math.round(c[1] * 1e4) / 1e4, Math.round(c[0] * 1e4) / 1e4]) });
      }
      return out;
    });
  },

  async pireps(q) {
    const b = parseBbox(q.bbox);
    const box = [Math.floor(b.s), Math.floor(b.w), Math.ceil(b.n), Math.ceil(b.e)].join(',');
    return cached('pireps:' + box, 5 * 60e3, async () => {
      const d = await get(AWC + 'pirep?bbox=' + box + '&format=json', { type: 'json' });
      return thin((d || []).filter(p => p.lat != null && p.lon != null), 200).map(p => ({ lat: p.lat, lon: p.lon, fl: p.fltLvl, ac: p.acType, raw: p.rawOb || '', time: p.obsTime, tb: p.tbInt1 || '', ic: p.icgInt1 || '' }));
    });
  },

  async traffic(q) {
    const lat = Number(q.lat), lon = Number(q.lon), r = Math.max(5, Math.min(120, Number(q.r) || 40));
    if (isNaN(lat) || isNaN(lon)) throw httpErr(400, 'lat/lon required');
    const key = lat.toFixed(1) + ',' + lon.toFixed(1) + ',' + Math.round(r / 10);
    return cached('traffic:' + key, 6e3, async () => {
      // Two community ADS-B networks with the same data format; the second covers the first being rate-limited.
      const ll = [lat.toFixed(3), lon.toFixed(3), Math.round(r)];
      const d = await get('https://api.adsb.lol/v2/point/' + ll.join('/'), { timeout: 10000 })
        .catch(() => get('https://opendata.adsb.fi/api/v3/lat/' + ll[0] + '/lon/' + ll[1] + '/dist/' + ll[2], { timeout: 10000 }));
      const c = { lat, lon };
      return (d.ac || []).filter(a => a.lat != null && a.lon != null).map(a => ({ hex: a.hex, cs: (a.flight || '').trim(), reg: a.r || '', type: a.t || '', alt: a.alt_baro, gs: a.gs, trk: a.track, vs: a.baro_rate, lat: a.lat, lon: a.lon }))
        .sort((a, b) => distNm(c, a) - distNm(c, b)).slice(0, 120);
    });
  },

  async radar() { return cached('radar', 2 * 60e3, () => get('https://api.rainviewer.com/public/weather-maps.json')); },
  plan
};

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
function sendFile(res, base, rel) {
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': base === LEAFLET ? 'max-age=86400' : 'no-cache' });
    res.end(buf);
  });
}
async function handler(req, res) {
  let u;
  try { u = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
  if (u.pathname.startsWith('/api/')) {
    const fn = api[u.pathname.slice(5)];
    try {
      if (!fn || !Object.prototype.hasOwnProperty.call(api, u.pathname.slice(5))) throw httpErr(404, 'No such endpoint');
      if (!db.ready && u.pathname !== '/api/status') throw httpErr(503, 'Airport database is still loading, try again in a moment');
      const body = JSON.stringify(await fn(Object.fromEntries(u.searchParams)));
      const gz = /gzip/.test(req.headers['accept-encoding'] || '') && body.length > 1024;
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
      res.end(gz ? zlib.gzipSync(body) : body);
    } catch (e) {
      res.writeHead(e.status || 502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.name === 'AbortError' ? 'Upstream data source timed out' : e.message }));
    }
    return;
  }
  if (u.pathname.startsWith('/vendor/leaflet/')) return sendFile(res, LEAFLET, decodeURIComponent(u.pathname.slice(16)));
  sendFile(res, PUB, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
}

http.createServer(handler).listen(PORT, '0.0.0.0', () => {
  const ips = []; const ifs = os.networkInterfaces();
  for (const k in ifs) for (const i of ifs[k]) if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
  console.log('Windrose EFB on this Mac:  http://localhost:' + PORT);
  ips.forEach(ip => console.log('On your iPad (same Wi-Fi): http://' + ip + ':' + PORT + '   or with GPS: https://' + ip + ':' + TLS_PORT));
});
// HTTPS with a self-signed certificate so iPad Safari will allow GPS (geolocation needs a secure page).
// Skipped on a hosting service, which provides real HTTPS itself.
if (!process.env.RENDER && !process.env.NO_TLS) try {
  const key = path.join(DATA, 'key.pem'), cert = path.join(DATA, 'cert.pem');
  if (!fs.existsSync(key) || !fs.existsSync(cert)) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '800', '-subj', '/CN=windrose-efb.local'], { stdio: 'ignore' });
  https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handler).listen(TLS_PORT, '0.0.0.0').on('error', e => console.warn('HTTPS disabled: ' + e.message));
} catch (e) { console.warn('HTTPS disabled: ' + e.message); }

loadDb().catch(e => console.error('Database load failed: ' + e.message))
  .then(() => loadPlates()).catch(() => {})
  .then(() => loadMetars()).catch(() => {});
