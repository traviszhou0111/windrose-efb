// Flight planning: route entry, live winds-aloft navlog, terrain profile, saved flights.
(function () {
  'use strict';
  var $ = EFB.$, esc = EFB.esc, api = EFB.api, store = EFB.store;
  var flights = store.get('flights', []), last = null;
  var FIELDS = ['route', 'alt', 'tas', 'gph', 'fob'];

  function form() { var f = {}; FIELDS.forEach(function (k) { f[k] = $('fp-' + k).value.trim(); }); f.etd = $('fp-etd').value; return f; }
  function fill(f) { FIELDS.forEach(function (k) { if (f[k] != null) $('fp-' + k).value = f[k]; }); $('fp-etd').value = f.etd || ''; }
  function persist() { store.set('fpdraft', form()); }
  fill(store.get('fpdraft', {}));
  FIELDS.concat(['etd']).forEach(function (k) { $('fp-' + k).addEventListener('change', persist); });

  function renderSaved() {
    $('flt-list').innerHTML = flights.length ? flights.map(function (f, i) {
      return '<div class="item" data-i="' + i + '"><b>' + esc(f.route.split(/\s+/)[0] + ' → ' + f.route.split(/\s+/).pop()) + '</b><small>' + esc(f.route) + ' · ' + esc(f.alt) + ' ft</small><small><a href="#" data-del="' + i + '" style="color:#ff8a80">Delete</a></small></div>';
    }).join('') : '<div class="empty">No saved flights</div>';
  }
  $('flt-list').addEventListener('click', function (e) {
    var del = e.target.getAttribute('data-del');
    if (del != null) { e.preventDefault(); flights.splice(+del, 1); store.set('flights', flights); renderSaved(); return; }
    var el = e.target.closest('.item'); if (!el) return;
    fill(flights[+el.getAttribute('data-i')]); persist(); compute();
  });

  function drawProfile(p) {
    var cv = $('fp-profile'); if (!cv || !p.profile.length) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    var g = cv.getContext('2d'); g.scale(dpr, dpr);
    var L = 46, B = 20, T = 8, R = 8, top = Math.max(p.alt, p.maxTerrain) * 1.2 + 500;
    var x = function (d) { return L + (W - L - R) * d / p.total; }, y = function (ft) { return H - B - (H - B - T) * ft / top; };
    g.font = '11px -apple-system, Helvetica, Arial'; g.fillStyle = '#8aa0b5'; g.strokeStyle = '#1c2c3d'; g.lineWidth = 1;
    var step = top > 20000 ? 10000 : top > 8000 ? 4000 : 2000, a;
    for (a = 0; a <= top; a += step) { g.beginPath(); g.moveTo(L, y(a)); g.lineTo(W - R, y(a)); g.stroke(); g.fillText(a.toLocaleString(), 4, y(a) + 4); }
    g.beginPath(); g.moveTo(x(0), y(0));
    p.profile.forEach(function (s) { g.lineTo(x(s.d), y(s.ft)); });
    g.lineTo(x(p.total), y(0)); g.closePath(); g.fillStyle = '#6b4f2a'; g.fill(); g.strokeStyle = '#c79a5b'; g.stroke();
    // cruise altitude line, red where within 1000 ft of terrain
    for (var i = 1; i < p.profile.length; i++) {
      var s0 = p.profile[i - 1], s1 = p.profile[i];
      g.beginPath(); g.moveTo(x(s0.d), y(p.alt)); g.lineTo(x(s1.d), y(p.alt));
      g.strokeStyle = (p.alt - Math.max(s0.ft, s1.ft) < 1000) ? '#ff3b30' : '#e052f0'; g.lineWidth = 3; g.stroke();
    }
    g.fillStyle = '#c5d3e0'; var acc = 0;
    g.fillText(p.points[0].id, x(0), H - 5);
    p.legs.forEach(function (l, j) { acc += l.dist; var lab = p.points[j + 1].id, w = g.measureText(lab).width; g.fillText(lab, Math.min(x(acc), W - R - w), H - 5); });
  }

  function render(p) {
    var fob = Number($('fp-fob').value) || 0, reserve = fob - p.fuel, resMin = p.gph > 0 ? reserve / p.gph * 60 : null;
    var clear = p.maxTerrain != null ? p.alt - p.maxTerrain : null;
    var stat = function (label, val, cls) { return '<div class="stat ' + (cls || '') + '"><span>' + label + '</span><b>' + val + '</b></div>'; };
    var h = '<div class="stats">' + stat('Distance', p.total.toFixed(0) + ' nm') + stat('Time enroute', EFB.hm(p.ete)) + stat('Fuel burn', p.fuel.toFixed(1) + ' gal') +
      (p.gph > 0 && fob > 0 ? stat('Fuel at landing', reserve.toFixed(1) + ' gal (' + (resMin > 0 ? EFB.hm(resMin) : '0:00') + ')', resMin < 45 ? 'bad' : 'good') : '') +
      (clear != null ? stat('Highest terrain', p.maxTerrain.toLocaleString() + ' ft', clear < 1000 ? 'bad' : 'good') : '') + '</div>';
    if (clear != null && clear < 1000) h += '<div class="err">Cruise altitude is ' + (clear < 0 ? 'BELOW' : 'within 1,000 ft of') + ' the highest terrain on this route.</div>';
    if (resMin != null && fob > 0 && resMin < 45) h += '<div class="err">Fuel at landing is under a 45 minute reserve.</div>';
    h += '<h3>Navlog</h3><div class="tablewrap"><table><tr><th>Leg</th><th>Dist</th><th>True crs</th><th>Wind</th><th>Mag hdg</th><th>GS</th><th>ETE</th><th>Fuel</th></tr>' +
      p.legs.map(function (l) {
        return '<tr><td><b>' + esc(l.from) + '</b> → <b>' + esc(l.to) + '</b></td><td>' + l.dist.toFixed(1) + '</td><td>' + EFB.hdg(l.tc) + '</td><td>' + EFB.hdg(l.wdir) + ' / ' + Math.round(l.wspd) + '</td><td>' + EFB.hdg(l.mh) + '</td><td>' + Math.round(l.gs) + '</td><td>' + EFB.hm(l.ete) + '</td><td>' + l.fuel.toFixed(1) + '</td></tr>';
      }).join('') +
      '<tr class="total"><td>Total</td><td>' + p.total.toFixed(1) + '</td><td></td><td></td><td></td><td></td><td>' + EFB.hm(p.ete) + '</td><td>' + p.fuel.toFixed(1) + '</td></tr></table></div>' +
      '<div class="hint">Winds aloft: ' + esc(p.windSrc) + ', fetched ' + EFB.zulu(Date.parse(p.generated)) + '. Level cruise only (no climb or descent allowance). Magnetic variation is approximated from the nearest navaid.</div>' +
      '<h3>Terrain profile</h3>' + (p.profile.length ? '<canvas id="fp-profile"></canvas>' : '<div class="sub">Terrain data unavailable right now.</div>') +
      '<h3>Waypoints</h3><div class="tablewrap"><table>' + p.points.map(function (w) { return '<tr><td><b>' + esc(w.id) + '</b></td><td>' + esc(w.kind) + '</td><td>' + esc(w.name) + '</td><td>' + w.lat.toFixed(4) + ', ' + w.lon.toFixed(4) + '</td></tr>'; }).join('') + '</table></div>';
    $('fp-out').innerHTML = h; drawProfile(p);
  }

  function compute(thenMap) {
    var f = form();
    if (!f.route) { EFB.toast('Enter a route first'); return; }
    $('fp-out').innerHTML = '<div class="sub">Fetching live winds and terrain…</div>';
    var q = 'plan?route=' + encodeURIComponent(f.route) + '&alt=' + encodeURIComponent(f.alt) + '&tas=' + encodeURIComponent(f.tas) + '&gph=' + encodeURIComponent(f.gph) + (f.etd ? '&etd=' + encodeURIComponent(f.etd + ':00Z') : '');
    api(q).then(function (p) {
      last = p; render(p);
      if (thenMap) EFB.showRoute(p.points, p.route + ' · ' + p.total.toFixed(0) + ' nm · ' + EFB.hm(p.ete));
    }).catch(function (e) { last = null; $('fp-out').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  }
  $('fp-go').addEventListener('click', function () { persist(); compute(false); });
  $('fp-map').addEventListener('click', function () { persist(); compute(true); });
  $('fp-route').addEventListener('keydown', function (e) { if (e.key === 'Enter') { persist(); compute(false); } });
  $('fp-save').addEventListener('click', function () {
    var f = form(); if (!f.route) { EFB.toast('Enter a route first'); return; }
    f.route = f.route.toUpperCase();
    flights = [f].concat(flights.filter(function (x) { return x.route !== f.route; })).slice(0, 30);
    store.set('flights', flights); renderSaved(); EFB.toast('Flight saved');
  });
  $('fp-log').addEventListener('click', function () {
    if (!last) { EFB.toast('Compute the navlog first'); return; }
    EFB.prefillLog({ from: last.points[0].id, to: last.points[last.points.length - 1].id, time: Math.round(last.ete / 6) / 10, rem: last.route });
  });
  EFB.addToRoute = function (id) {
    var cur = $('fp-route').value.trim().toUpperCase();
    $('fp-route').value = cur ? cur + ' ' + id : id; persist();
    EFB.toast(id + ' added to route: ' + $('fp-route').value);
  };
  window.addEventListener('resize', EFB.debounce(function () { if (last && EFB.view() === 'flights') drawProfile(last); }, 200));
  EFB.onShow('flights', function () { if (last) drawProfile(last); });
  renderSaved();
})();
