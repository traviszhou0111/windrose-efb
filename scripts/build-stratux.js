// Bakes a compact airport list into the offline Stratux traffic page.
// Run after the server has downloaded data/airports.csv:  node scripts/build-stratux.js
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const lines = fs.readFileSync(path.join(root, 'data', 'airports.csv'), 'utf8').split('\n');
const cells = l => { const o = []; let f = '', q = false; for (const c of l) { if (c === '"') q = !q; else if (c === ',' && !q) { o.push(f); f = ''; } else f += c; } o.push(f); return o; };
const head = cells(lines[0]), ix = n => head.indexOf(n);
const rank = { large_airport: 0, medium_airport: 1, small_airport: 2 };
const out = [];
for (const l of lines.slice(1)) {
  const r = cells(l); const type = r[ix('type')], icao = r[ix('icao_code')];
  // North American airports that have an ICAO identifier; bigger airports first so they win when the list is capped on screen
  if (!(type in rank) || !/^(K|P[AHG]|C[YZ]|MM)[A-Z0-9]{2,3}$/.test(icao) || r[ix('continent')] !== 'NA') continue;
  out.push([rank[type], icao, +(+r[ix('latitude_deg')]).toFixed(3), +(+r[ix('longitude_deg')]).toFixed(3)]);
}
out.sort((a, b) => a[0] - b[0]);
const src = fs.readFileSync(path.join(__dirname, 'stratux.src.html'), 'utf8');
if (!src.includes('/*AIRPORTS*/[]')) throw new Error('placeholder missing');
const html = src.replace('/*AIRPORTS*/[]', JSON.stringify(out.map(a => a.slice(1))));
fs.writeFileSync(path.join(root, 'public', 'stratux.html'), html);
console.log(out.length + ' airports, ' + Math.round(html.length / 1024) + ' KB');
