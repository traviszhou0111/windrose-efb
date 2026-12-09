// Moving map: base charts, live overlays, search, GPS own-ship, route line.
(function () {
  'use strict';
  var $ = EFB.$, esc = EFB.esc, api = EFB.api, store = EFB.store;
  var FAA = 'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/';
  var CAT_COLOR = { VFR: '#1f9d4c', MVFR: '#2a6fe0', IFR: '#d93030', LIFR: '#c13ad0' };

  var saved = store.get('mapview', { lat: 37.6, lon: -122.2, z: 8 });
  var map = L.map('map', { preferCanvas: true, zoomControl: false, worldCopyJump: true, minZoom: 3, maxZoom: 14, attributionControl: true })
    .setView([saved.lat, saved.lon], saved.z);
  map.attributionControl.setPrefix(false);

  // ----- base layers -----
  var dark = function () { return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 14, className: 'dark-tiles', attribution: '&copy; OpenStreetMap contributors' }); };
  function chart(name, minN, maxN) {
    return function () {
      return L.layerGroup([dark(), L.tileLayer(FAA + name + '/MapServer/tile/{z}/{y}/{x}', { minZoom: minN - 1, minNativeZoom: minN, maxNativeZoom: maxN, maxZoom: 14, attribution: 'FAA charts' })]);
    };
  }
  var BASES = [
    { id: 'dark', name: 'Dark', minHint: 0, make: dark },
    { id: 'street', name: 'Street', minHint: 0, make: function () { return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 14, attribution: '&copy; OpenStreetMap contributors' }); } },
    { id: 'sat', name: 'Satellite', minHint: 0, make: function () { return L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 14, attribution: 'Imagery &copy; Esri' }); } },
    { id: 'vfr', name: 'VFR Sectional (FAA)', minHint: 7, make: chart('VFR_Sectional', 8, 12) },
    { id: 'tac', name: 'VFR Terminal Area (FAA)', minHint: 9, make: chart('VFR_Terminal', 10, 12) },
    { id: 'ifrl', name: 'IFR Low Enroute (FAA)', minHint: 6, make: chart('IFR_AreaLow', 7, 12) },
    { id: 'ifrh', name: 'IFR High Enroute (FAA)', minHint: 4, make: chart('IFR_High', 5, 9) }
  ];
  var baseId = store.get('base', 'vfr'), baseLayer = null;
  function setBase(id) {
    var b = BASES.filter(function (x) { return x.id === id; })[0] || BASES[0];
    if (baseLayer) map.removeLayer(baseLayer);
    baseLayer = b.make().addTo(map);
    if (baseLayer.setZIndex) baseLayer.setZIndex(1);
    baseId = b.id; store.set('base', b.id); renderPanel(); status();
  }

  // ----- overlays -----
  var groups = {}, on = store.get('overlays', { metar: true, airports: true });
  var info = {}; // status text per overlay
  var OVERLAYS = [
    { id: 'radar', name: 'Radar' },
    { id: 'metar', name: 'Flight category (METAR)' },
    { id: 'airports', name: 'Airports' },
    { id: 'hazards', name: 'SIGMETs / G-AIRMETs' },
    { id: 'tfrs', name: 'TFRs' },
    { id: 'pireps', name: 'PIREPs' },
    { id: 'traffic', name: 'Live traffic (ADS-B)' }
  ];
  OVERLAYS.forEach(function (o) { groups[o.id] = L.layerGroup(); });
  var routeGroup = L.layerGroup().addTo(map), ownGroup = L.layerGroup().addTo(map);

  function bbox() { var b = map.getBounds().pad(0.1); return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(function (v) { return v.toFixed(3); }).join(','); }
  function popActions(id, lat, lon) {
    return '<div class="pop-actions"><button class="btn small" data-act="airport" data-id="' + esc(id) + '">Details</button>' +
      '<button class="btn small" data-act="route" data-id="' + esc(id) + '">Add to route</button></div>';
  }
  var loaders = {
    radar: function () {
      return api('radar').then(function (r) {
        var past = (r.radar && r.radar.past) || []; if (!past.length) { info.radar = 'Radar unavailable'; return; }
        var f = past[past.length - 1];
        groups.radar.clearLayers();
        groups.radar.addLayer(L.tileLayer(r.host + f.path + '/256/{z}/{x}/{y}/4/1_1.png', { opacity: 0.7, maxNativeZoom: 7, maxZoom: 14, zIndex: 20, attribution: 'Radar: RainViewer' }));
        info.radar = 'Radar ' + EFB.zulu(f.time * 1000);
      });
    },
    metar: function () {
      if (map.getZoom() < 5) { groups.metar.clearLayers(); info.metar = 'Zoom in for METARs'; return Promise.resolve(); }
      return api('metars?bbox=' + bbox()).then(function (r) {
        groups.metar.clearLayers();
        r.stations.forEach(function (s) {
          var m = L.circleMarker([s.lat, s.lon], { radius: 7, weight: 1.5, color: '#fff', fillColor: CAT_COLOR[s.cat] || '#5b6b7b', fillOpacity: 1 });
          m.bindPopup(function () {
            return '<div class="pop-title">' + esc(s.id) + ' ' + EFB.catBadge(s.cat) + '</div><div class="raw">' + esc(s.raw) + '</div>' + popActions(s.id);
          });
          groups.metar.addLayer(m);
        });
        info.metar = r.stations.length + ' METARs ' + EFB.zulu(r.at);
      });
    },
    airports: function () {
      var z = map.getZoom();
      return api('airports?bbox=' + bbox() + '&z=' + z).then(function (list) {
        groups.airports.clearLayers();
        list.forEach(function (a, i) {
          var m = L.circleMarker([a.lat, a.lon], { radius: a.rank === 0 ? 5 : 4, weight: 2, color: '#7fd0ff', fillColor: '#0e1621', fillOpacity: 0.9 });
          m.bindPopup('<div class="pop-title">' + esc(a.id) + '</div><div>' + esc(a.name) + '</div>' + popActions(a.id));
          if (z >= 9 && i < 40) m.bindTooltip(esc(a.id), { permanent: true, direction: 'top', offset: [0, -4], className: 'apt-label' });
          groups.airports.addLayer(m);
        });
      });
    },
    hazards: function () {
      return api('hazards').then(function (list) {
        groups.hazards.clearLayers();
        list.forEach(function (h) {
          var sig = h.kind !== 'G-AIRMET';
          var color = /ICE|FZLVL/.test(h.hazard) ? '#5cc8ff' : /TURB|LLWS|SFC_WND/.test(h.hazard) ? '#ffb347' : /IFR|MT_OBSC/.test(h.hazard) ? '#c98bff' : '#ff6b6b';
          var p = L.polygon(h.coords, { color: color, weight: sig ? 2.5 : 1.5, dashArray: sig ? null : '6 5', fillOpacity: sig ? 0.15 : 0.05 });
          p.bindPopup('<div class="pop-title">' + esc(h.label) + '</div><div class="raw">' + esc(h.raw) + '</div>');
          groups.hazards.addLayer(p);
        });
        info.hazards = list.length + ' advisories';
      });
    },
    tfrs: function () {
      return api('tfrs').then(function (list) {
        groups.tfrs.clearLayers();
        list.forEach(function (t) {
          var p = L.polygon(t.coords, { color: '#ff3b30', weight: 2, fillOpacity: 0.25 });
          p.bindPopup('<div class="pop-title">TFR ' + esc(t.id) + '</div><div>' + esc(t.type) + '</div><div class="sub">' + esc(t.title) + '</div>' +
            '<div class="pop-actions"><a class="btn small" style="line-height:30px;text-decoration:none" target="_blank" rel="noopener" href="https://tfr.faa.gov/tfr3/?page=detail_' + encodeURIComponent(t.id.replace('/', '_')) + '">FAA details</a></div>');
          groups.tfrs.addLayer(p);
        });
        info.tfrs = list.length + ' TFRs';
      });
    },
    pireps: function () {
      if (map.getZoom() < 5) { groups.pireps.clearLayers(); info.pireps = 'Zoom in for PIREPs'; return Promise.resolve(); }
      return api('pireps?bbox=' + bbox()).then(function (list) {
        groups.pireps.clearLayers();
        list.forEach(function (p) {
          var bad = /MOD|SEV|EXTM/.test(p.tb + ' ' + p.ic);
          var m = L.circleMarker([p.lat, p.lon], { radius: 5, weight: 2, color: bad ? '#ffb347' : '#ffe98a', fillColor: '#3a2f00', fillOpacity: 0.9 });
          m.bindPopup('<div class="pop-title">PIREP ' + esc(p.ac || '') + (p.fl ? ' FL' + EFB.pad(p.fl, 3) : '') + '</div><div class="raw">' + esc(p.raw) + '</div>');
          groups.pireps.addLayer(m);
        });
        info.pireps = list.length + ' PIREPs';
      });
    },
    traffic: function () {
      if (map.getZoom() < 7) { groups.traffic.clearLayers(); info.traffic = 'Zoom in for traffic'; return Promise.resolve(); }
      var c = map.getCenter(), r = Math.min(120, map.getBounds().getNorthEast().distanceTo(c) / 1852);
      return api('traffic?lat=' + c.lat.toFixed(3) + '&lon=' + c.lng.toFixed(3) + '&r=' + Math.round(r)).then(function (list) {
        groups.traffic.clearLayers();
        list.forEach(function (a) {
          var ground = a.alt === 'ground';
          var icon = L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: '<svg class="plane" viewBox="0 0 22 22" style="transform:rotate(' + (Number(a.trk) || 0) + 'deg)"><path d="M11 1 L15 19 L11 15.5 L7 19Z" fill="' + (ground ? '#8aa0b5' : '#5cffb0') + '" stroke="#062" stroke-width="1"/></svg>' });
          var m = L.marker([a.lat, a.lon], { icon: icon });
          m.bindPopup('<div class="pop-title">' + esc(a.cs || a.reg || a.hex) + '</div><div>' + esc([a.type, a.reg].filter(Boolean).join(' · ')) + '</div>' +
            '<div>' + (ground ? 'On ground' : esc(a.alt) + ' ft') + ' · ' + Math.round(a.gs || 0) + ' kt · ' + EFB.hdg(a.trk || 0) + (a.vs ? ' · ' + (a.vs > 0 ? '+' : '') + Math.round(a.vs) + ' fpm' : '') + '</div>');
          groups.traffic.addLayer(m);
        });
        info.traffic = list.length + ' aircraft';
      });
    }
  };
  var MOVE_BOUND = { metar: 1, airports: 1, pireps: 1, traffic: 1 };
  function load(id) {
    if (!on[id]) return;
    Promise.resolve().then(loaders[id]).then(status, function (e) { info[id] = OVERLAYS.filter(function (o) { return o.id === id; })[0].name + ': ' + e.message; status(); });
  }
  function setOverlay(id, state) {
    on[id] = state; store.set('overlays', on);
    if (state) { groups[id].addTo(map); load(id); } else { map.removeLayer(groups[id]); groups[id].clearLayers(); delete info[id]; }
    renderPanel(); status();
  }
  function status() {
    var parts = [], b = BASES.filter(function (x) { return x.id === baseId; })[0];
    if (b && map.getZoom() < b.minHint) parts.push('Zoom in to see the ' + b.name + ' chart');
    OVERLAYS.forEach(function (o) { if (on[o.id] && info[o.id]) parts.push(info[o.id]); });
    $('map-status').textContent = parts.join('  |  ');
    $('map-status').classList.toggle('hidden', !parts.length);
  }
  function renderPanel() {
    $('base-list').innerHTML = BASES.map(function (b) { return '<button data-base="' + b.id + '" class="' + (b.id === baseId ? 'on' : '') + '">' + esc(b.name) + '</button>'; }).join('');
    $('overlay-list').innerHTML = OVERLAYS.map(function (o) { return '<button data-ov="' + o.id + '" class="' + (on[o.id] ? 'on' : '') + '">' + esc(o.name) + '</button>'; }).join('');
  }
  $('layers-panel').addEventListener('click', function (e) {
    var b = e.target.getAttribute('data-base'), o = e.target.getAttribute('data-ov');
    if (b) setBase(b); if (o) setOverlay(o, !on[o]);
  });
  $('btn-layers').addEventListener('click', function () { $('layers-panel').classList.toggle('hidden'); });
  map.on('click', function () { $('layers-panel').classList.add('hidden'); $('map-results').classList.add('hidden'); });

  map.on('moveend', EFB.debounce(function () {
    var c = map.getCenter(); store.set('mapview', { lat: c.lat, lon: c.lng, z: map.getZoom() });
    for (var id in MOVE_BOUND) load(id);
    status();
  }, 500));
  // Periodic refresh only while the map tab is visible, to spare the iPad.
  var tick = 0;
  setInterval(function () {
    if (EFB.view() !== 'map' || document.hidden) return;
    tick++;
    load('traffic');
    if (tick % 30 === 0) { load('radar'); load('metar'); load('pireps'); }
    if (tick % 60 === 0) { load('hazards'); load('tfrs'); }
  }, 10000);

  // Popup buttons
  document.addEventListener('click', function (e) {
    var act = e.target.getAttribute && e.target.getAttribute('data-act'); if (!act) return;
    var id = e.target.getAttribute('data-id');
    if (act === 'airport') { map.closePopup(); EFB.openAirport(id); }
    if (act === 'route') { map.closePopup(); EFB.addToRoute(id); }
  });

  // ----- search -----
  var results = [];
  $('map-search').addEventListener('input', EFB.debounce(function () {
    var q = $('map-search').value.trim();
    if (q.length < 2) { $('map-results').classList.add('hidden'); return; }
    api('search?q=' + encodeURIComponent(q)).then(function (list) {
      results = list;
      $('map-results').innerHTML = list.length ? list.map(function (r, i) {
        return '<div class="item" data-i="' + i + '"><b>' + esc(r.id) + '</b>' + esc(r.name) + '<small>' + esc(r.kind === 'navaid' ? r.type : [r.city, r.region].filter(Boolean).join(', ')) + '</small></div>';
      }).join('') : '<div class="item">No matches</div>';
      $('map-results').classList.remove('hidden');
    }).catch(function (e) { EFB.toast(e.message); });
  }, 300));
  $('map-results').addEventListener('click', function (e) {
    var el = e.target.closest('.item'); if (!el || !el.getAttribute('data-i')) return;
    var r = results[+el.getAttribute('data-i')];
    $('map-results').classList.add('hidden'); $('map-search').value = r.id; $('map-search').blur();
    map.setView([r.lat, r.lon], Math.max(map.getZoom(), 10));
    L.popup().setLatLng([r.lat, r.lon]).setContent('<div class="pop-title">' + esc(r.id) + '</div><div>' + esc(r.name) + '</div>' + (r.kind === 'airport' ? popActions(r.id) : '<div class="pop-actions"><button class="btn small" data-act="route" data-id="' + esc(r.id) + '">Add to route</button></div>')).openOn(map);
  });

  // ----- GPS own-ship -----
  var watchId = null, follow = false, ownMarker = null, ownAcc = null;
  function stopGps() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; ownGroup.clearLayers(); ownMarker = null; ownAcc = null;
    $('instruments').classList.add('hidden'); $('btn-locate').classList.remove('active');
  }
  $('btn-locate').addEventListener('click', function () {
    if (watchId != null) { stopGps(); return; }
    if (!navigator.geolocation) { EFB.toast('This browser has no location support'); return; }
    if (!window.isSecureContext) { EFB.toast('GPS needs the secure address. Open the https:// link shown in the server window on your Mac.', 7000); return; }
    follow = true; $('btn-locate').classList.add('active');
    watchId = navigator.geolocation.watchPosition(function (p) {
      var c = p.coords, ll = [c.latitude, c.longitude];
      var icon = L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15], html: '<svg class="own" viewBox="0 0 30 30" style="transform:rotate(' + (c.heading || 0) + 'deg)"><path d="M15 2 L22 26 L15 21 L8 26Z" fill="#4fb3ff" stroke="#fff" stroke-width="2"/></svg>' });
      if (!ownMarker) { ownAcc = L.circle(ll, { radius: c.accuracy, color: '#4fb3ff', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(ownGroup); ownMarker = L.marker(ll, { icon: icon, interactive: false, zIndexOffset: 1000 }).addTo(ownGroup); }
      else { ownMarker.setLatLng(ll); ownMarker.setIcon(icon); ownAcc.setLatLng(ll); ownAcc.setRadius(c.accuracy); }
      if (follow) map.setView(ll, Math.max(map.getZoom(), 10), { animate: false });
      $('instruments').classList.remove('hidden');
      $('in-gs').textContent = c.speed != null && c.speed >= 0 ? Math.round(c.speed * 1.94384) + ' kt' : '--';
      $('in-trk').textContent = c.heading != null && !isNaN(c.heading) && c.speed > 1 ? EFB.hdg(c.heading) : '--';
      $('in-alt').textContent = c.altitude != null ? Math.round(c.altitude * 3.28084) + ' ft' : '--';
      $('in-acc').textContent = Math.round(c.accuracy) + ' m';
      $('in-pos').textContent = c.latitude.toFixed(4) + ', ' + c.longitude.toFixed(4);
    }, function (err) { stopGps(); EFB.toast('Location unavailable: ' + err.message); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  });
  map.on('dragstart', function () { follow = false; });

  // ----- route line -----
  EFB.showRoute = function (pts, summary) {
    routeGroup.clearLayers();
    if (!pts || pts.length < 2) { $('route-chip').classList.add('hidden'); return; }
    var lls = pts.map(function (p) { return [p.lat, p.lon]; });
    L.polyline(lls, { color: '#000', weight: 7, opacity: 0.5, interactive: false }).addTo(routeGroup);
    L.polyline(lls, { color: '#e052f0', weight: 4, interactive: false }).addTo(routeGroup);
    pts.forEach(function (p) {
      L.circleMarker([p.lat, p.lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#e052f0', fillOpacity: 1 }).bindPopup('<div class="pop-title">' + esc(p.id) + '</div><div>' + esc(p.name || '') + '</div>').addTo(routeGroup);
    });
    $('route-chip').textContent = summary || pts.map(function (p) { return p.id; }).join(' → ');
    $('route-chip').classList.remove('hidden');
    EFB.show('map'); map.invalidateSize(); map.fitBounds(lls, { padding: [50, 50], maxZoom: 11 });
  };
  EFB.flyTo = function (lat, lon) { EFB.show('map'); map.invalidateSize(); map.setView([lat, lon], 11); };
  EFB.onShow('map', function () { map.invalidateSize(); });

  // ----- start -----
  setBase(baseId);
  OVERLAYS.forEach(function (o) { if (on[o.id]) { groups[o.id].addTo(map); load(o.id); } });
  renderPanel();
})();
