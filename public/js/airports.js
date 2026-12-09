// Airports: search, favorites, live METAR/TAF, runways with wind components, frequencies, FAA procedures.
(function () {
  'use strict';
  var $ = EFB.$, esc = EFB.esc, api = EFB.api, store = EFB.store;
  var favs = store.get('favs', []), recents = store.get('recents', []), current = null, seq = 0;

  function renderList(items, title) {
    $('apt-list').innerHTML = (title ? '<div class="side-head">' + esc(title) + '</div>' : '') + (items.length ? items.map(function (a) {
      return '<div class="item' + (current === a.id ? ' sel' : '') + '" data-id="' + esc(a.id) + '"><b>' + esc(a.id) + '</b>' + esc(a.name) + '<small>' + esc([a.city, a.region].filter(Boolean).join(', ')) + '</small></div>';
    }).join('') : '<div class="empty">Nothing here yet</div>');
  }
  function renderHome() {
    var seen = {}, items = favs.concat(recents).filter(function (a) { if (seen[a.id]) return false; seen[a.id] = 1; return true; });
    renderList(items, favs.length ? 'Favorites & recent' : 'Recent');
  }
  $('apt-search').addEventListener('input', EFB.debounce(function () {
    var q = $('apt-search').value.trim();
    if (q.length < 2) { renderHome(); return; }
    api('search?q=' + encodeURIComponent(q)).then(function (list) {
      renderList(list.filter(function (r) { return r.kind === 'airport'; }), 'Results');
    }).catch(function (e) { EFB.toast(e.message); });
  }, 300));
  $('apt-list').addEventListener('click', function (e) { var el = e.target.closest('.item'); if (el) open(el.getAttribute('data-id')); });

  function decodeMetar(m) {
    var wind = m.wspd == null ? 'N/A' : (m.wspd === 0 ? 'Calm' : (m.wdir === 'VRB' ? 'Variable' : EFB.hdg(m.wdir)) + ' at ' + m.wspd + ' kt' + (m.wgst ? ', gusting ' + m.wgst + ' kt' : ''));
    var clouds = (m.clouds || []).map(function (c) { return c.cover + (c.base != null ? ' ' + c.base + ' ft' : ''); }).join(', ') || m.cover || 'N/A';
    var stats = [
      ['Wind', wind], ['Visibility', m.visib != null ? m.visib + ' sm' : 'N/A'], ['Clouds (AGL)', clouds],
      ['Temp / Dewpoint', m.temp != null ? Math.round(m.temp) + '°C / ' + (m.dewp != null ? Math.round(m.dewp) + '°C' : '--') : 'N/A'],
      ['Altimeter', m.altim != null ? (m.altim * 0.0295300).toFixed(2) + ' inHg' : 'N/A'],
      ['Observed', m.reportTime ? EFB.zulu(Date.parse(m.reportTime)) + ' (' + Math.max(0, Math.round((Date.now() - m.obsTime * 1000) / 60000)) + ' min ago)' : 'N/A']
    ];
    return '<div class="stats">' + stats.map(function (s) { return '<div class="stat"><span>' + s[0] + '</span><b style="font-size:15px">' + esc(s[1]) + '</b></div>'; }).join('') + '</div>';
  }
  function runwayTable(d, metar) {
    if (!d.runways.length) return '<div class="sub">No runway data</div>';
    var hasWind = metar && metar.wspd > 0 && typeof metar.wdir === 'number';
    var rows = [];
    d.runways.forEach(function (r) {
      [[r.le, r.leHdg], [r.he, r.heHdg]].forEach(function (end) {
        if (!end[0]) return;
        var hdg = end[1];
        if (hdg == null) { var n = parseInt(end[0], 10); if (!isNaN(n)) hdg = n * 10 + d.magVar; }
        var comp = '';
        if (hasWind && hdg != null) {
          var diff = (metar.wdir - hdg) * Math.PI / 180, head = metar.wspd * Math.cos(diff), cross = metar.wspd * Math.sin(diff);
          comp = (head >= 0 ? Math.round(head) + ' kt headwind' : Math.round(-head) + ' kt tailwind') + ', ' + Math.round(Math.abs(cross)) + ' kt from ' + (cross >= 0 ? 'right' : 'left');
        }
        rows.push({ id: end[0], r: r, comp: comp, head: hasWind && hdg != null ? metar.wspd * Math.cos((metar.wdir - hdg) * Math.PI / 180) : null });
      });
    });
    var best = null; rows.forEach(function (x) { if (x.head != null && (best == null || x.head > best.head)) best = x; });
    return '<div class="tablewrap"><table><tr><th>Runway</th><th>Length x width</th><th>Surface</th><th>Lights</th>' + (hasWind ? '<th>Wind now</th>' : '') + '</tr>' + rows.map(function (x) {
      return '<tr><td><b>' + esc(x.id) + '</b>' + (best === x ? ' <span class="cat VFR">best wind</span>' : '') + '</td><td>' + (x.r.len || '?') + ' x ' + (x.r.wid || '?') + ' ft</td><td>' + esc(x.r.surface || '') + '</td><td>' + (x.r.lighted ? 'Yes' : 'No') + '</td>' + (hasWind ? '<td>' + esc(x.comp) + '</td>' : '') + '</tr>';
    }).join('') + '</table></div>';
  }
  var PLATE_GROUPS = [['APD', 'Airport diagram'], ['IAP', 'Approaches'], ['DP', 'Departures'], ['STAR', 'Arrivals'], ['MIN', 'Minimums'], ['HOT', 'Hot spots'], ['LAH', 'LAHSO'], ['ODP', 'Obstacle departures'], ['DAU', 'Other']];
  function platesHtml(d) {
    if (!d.plates.length) return '<div class="sub">No FAA procedures published for this airport' + (d.platesCycle ? '' : ' (procedure index is still loading; reopen in a minute)') + '.</div>';
    var known = {}; PLATE_GROUPS.forEach(function (g) { known[g[0]] = 1; });
    return PLATE_GROUPS.map(function (g) {
      var list = d.plates.filter(function (p) { return p.code === g[0] || (g[0] === 'DAU' && !known[p.code]); });
      if (!list.length) return '';
      return '<h3>' + g[1] + '</h3><div class="plates">' + list.map(function (p) { return '<a target="_blank" rel="noopener" href="' + esc(p.url) + '"><small>PDF</small>' + esc(p.name) + '</a>'; }).join('') + '</div>';
    }).join('') + '<div class="hint">FAA d-TPP cycle ' + esc(d.platesCycle) + '. Plates open as PDFs straight from the FAA.</div>';
  }

  function open(id) {
    var my = ++seq; current = id;
    EFB.show('airports');
    $('apt-detail').innerHTML = '<div class="empty">Loading ' + esc(id) + '…</div>';
    api('airport?id=' + encodeURIComponent(id)).then(function (d) {
      if (my !== seq) return;
      var a = d.airport; current = a.id;
      recents = [{ id: a.id, name: a.name, city: a.city, region: a.region }].concat(recents.filter(function (r) { return r.id !== a.id; })).slice(0, 12);
      store.set('recents', recents);
      if ($('apt-search').value.trim().length < 2) renderHome();
      var isFav = favs.some(function (f) { return f.id === a.id; });
      $('apt-detail').innerHTML =
        '<h2>' + esc(a.icao || a.id) + ' <span id="apt-cat"></span></h2><div>' + esc(a.name) + '</div>' +
        '<div class="sub">' + esc([a.city, a.region].filter(Boolean).join(', ')) + ' · Elevation ' + (a.elev != null ? a.elev + ' ft' : 'n/a') + ' · ' + a.lat.toFixed(4) + ', ' + a.lon.toFixed(4) + '</div>' +
        '<div class="row"><button class="btn" id="apt-map">Show on map</button><button class="btn" id="apt-route">Add to route</button><button class="btn' + (isFav ? ' active' : '') + '" id="apt-fav">' + (isFav ? 'Favorited' : 'Favorite') + '</button><button class="btn" id="apt-refresh">Refresh weather</button></div>' +
        '<h3>Weather</h3><div id="apt-wx"><div class="sub">Loading live weather…</div></div>' +
        '<h3>Runways</h3><div id="apt-rwy">' + runwayTable(d, null) + '</div>' +
        '<h3>Frequencies</h3>' + (d.freqs.length ? '<div class="tablewrap"><table>' + d.freqs.map(function (f) { return '<tr><td><b>' + esc(f.type) + '</b></td><td>' + esc(f.desc || '') + '</td><td>' + (f.mhz != null ? f.mhz.toFixed(3) : '') + '</td></tr>'; }).join('') + '</table></div>' : '<div class="sub">No frequency data</div>') +
        '<h3>Procedures</h3>' + platesHtml(d);
      $('apt-map').onclick = function () { EFB.flyTo(a.lat, a.lon); };
      $('apt-route').onclick = function () { EFB.addToRoute(a.icao || a.id); };
      $('apt-fav').onclick = function () {
        if (favs.some(function (f) { return f.id === a.id; })) favs = favs.filter(function (f) { return f.id !== a.id; });
        else favs.unshift({ id: a.id, name: a.name, city: a.city, region: a.region });
        store.set('favs', favs); open(a.id);
      };
      function wx() {
        api('wx?id=' + encodeURIComponent(a.id)).then(function (w) {
          if (my !== seq) return;
          var h = '';
          if (w.nearestNote) h += '<div class="hint">No weather reporting here. Showing ' + esc(w.station) + ', ' + esc(w.nearestNote) + '.</div>';
          if (w.metar) { h += decodeMetar(w.metar) + '<div class="raw">' + esc(w.metar.rawOb) + '</div>'; $('apt-cat').innerHTML = EFB.catBadge(w.metar.fltCat); }
          else h += '<div class="sub">No METAR available nearby.</div>';
          if (w.taf) h += '<div class="raw">' + esc(String(w.taf.rawTAF || '').replace(/ (FM\d{6}|TEMPO|BECMG|PROB\d\d)/g, '\n  $1')) + '</div>';
          else h += '<div class="sub">No TAF issued for this station.</div>';
          $('apt-wx').innerHTML = h;
          if (w.metar && !w.nearestNote) $('apt-rwy').innerHTML = runwayTable(d, w.metar);
        }).catch(function (e) { if (my === seq) $('apt-wx').innerHTML = '<div class="err">Weather unavailable: ' + esc(e.message) + '</div>'; });
      }
      $('apt-refresh').onclick = wx; wx();
    }).catch(function (e) { if (my === seq) $('apt-detail').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  }
  EFB.openAirport = open;
  renderHome();
})();
