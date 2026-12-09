// Imagery, Logbook, Weight & Balance, ScratchPad. All personal data stays in this browser (localStorage).
(function () {
  'use strict';
  var $ = EFB.$, esc = EFB.esc, store = EFB.store;

  // ---------- Imagery (live from NOAA Aviation Weather Center) ----------
  var AWC = 'https://aviationweather.gov/data/products/';
  var PRODUCTS = [
    ['Surface analysis (current)', 'progs/F000_wpc_sfc.gif'],
    ['Surface prog, 12 hr', 'progs/F012_wpc_prog.gif'],
    ['Surface prog, 24 hr', 'progs/F024_wpc_prog.gif'],
    ['Surface prog, 36 hr', 'progs/F036_wpc_prog.gif'],
    ['Surface prog, 48 hr', 'progs/F048_wpc_prog.gif'],
    ['Clouds forecast, 3 hr', 'gfa/F03_gfa_clouds_us.png'],
    ['Clouds forecast, 6 hr', 'gfa/F06_gfa_clouds_us.png'],
    ['Clouds forecast, 12 hr', 'gfa/F12_gfa_clouds_us.png'],
    ['Surface forecast, 3 hr', 'gfa/F03_gfa_sfc_us.png'],
    ['Surface forecast, 6 hr', 'gfa/F06_gfa_sfc_us.png'],
    ['Surface forecast, 12 hr', 'gfa/F12_gfa_sfc_us.png']
  ];
  $('img-list').innerHTML = PRODUCTS.map(function (p, i) { return '<div class="item" data-i="' + i + '">' + esc(p[0]) + '</div>'; }).join('');
  $('img-list').addEventListener('click', function (e) {
    var el = e.target.closest('.item'); if (!el) return;
    var its = $('img-list').querySelectorAll('.item'), i;
    for (i = 0; i < its.length; i++) its[i].classList.toggle('sel', its[i] === el);
    var p = PRODUCTS[+el.getAttribute('data-i')], url = AWC + p[1] + '?t=' + Math.floor(Date.now() / 300000);
    $('img-detail').innerHTML = '<h2>' + esc(p[0]) + '</h2><div class="hint">Source: NOAA Aviation Weather Center. <a href="' + url + '" target="_blank" rel="noopener" style="color:#4fb3ff">Open full size</a></div><img alt="' + esc(p[0]) + '" src="' + url + '">';
    $('img-detail').querySelector('img').onerror = function () { $('img-detail').innerHTML = '<div class="err">This product is not available from NOAA right now.</div>'; };
  });

  // ---------- Logbook ----------
  var log = store.get('logbook', []);
  function today() { var d = new Date(); return d.getFullYear() + '-' + EFB.pad(d.getMonth() + 1, 2) + '-' + EFB.pad(d.getDate(), 2); }
  $('lg-date').value = today();
  function renderLog() {
    var sum = function (k) { return log.reduce(function (s, e) { return s + (Number(e[k]) || 0); }, 0); };
    var since = Date.now() - 90 * 864e5, ldg90 = log.filter(function (e) { return Date.parse(e.date) >= since; }).reduce(function (s, e) { return s + (Number(e.ldg) || 0); }, 0);
    var stat = function (l, v) { return '<div class="stat"><span>' + l + '</span><b>' + v + '</b></div>'; };
    $('log-totals').innerHTML = stat('Flights', log.length) + stat('Total time', sum('time').toFixed(1)) + stat('Night', sum('night').toFixed(1)) + stat('Instrument', sum('inst').toFixed(1)) + stat('Landings', sum('ldg')) + stat('Landings, 90 days', ldg90);
    $('log-table').innerHTML = log.length ? '<div class="tablewrap"><table><tr><th>Date</th><th>Aircraft</th><th>From</th><th>To</th><th>Total</th><th>Night</th><th>Inst</th><th>Ldg</th><th>Remarks</th><th></th></tr>' + log.map(function (e, i) {
      return '<tr><td>' + esc(e.date) + '</td><td>' + esc(e.ac) + '</td><td>' + esc(e.from) + '</td><td>' + esc(e.to) + '</td><td>' + (Number(e.time) || 0).toFixed(1) + '</td><td>' + (Number(e.night) || 0).toFixed(1) + '</td><td>' + (Number(e.inst) || 0).toFixed(1) + '</td><td>' + esc(e.ldg) + '</td><td style="white-space:normal">' + esc(e.rem) + '</td><td><button class="btn small danger" data-del="' + i + '">Delete</button></td></tr>';
    }).join('') + '</table></div>' : '<div class="empty">No entries yet</div>';
  }
  $('lg-add').addEventListener('click', function () {
    var e = { date: $('lg-date').value || today(), ac: $('lg-ac').value.trim().toUpperCase(), from: $('lg-from').value.trim().toUpperCase(), to: $('lg-to').value.trim().toUpperCase(), time: Number($('lg-time').value) || 0, ldg: Number($('lg-ldg').value) || 0, night: Number($('lg-night').value) || 0, inst: Number($('lg-inst').value) || 0, rem: $('lg-rem').value.trim() };
    if (!e.time) { EFB.toast('Enter the total time'); return; }
    log.unshift(e); log.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
    store.set('logbook', log); renderLog();
    ['from', 'to', 'time', 'rem'].forEach(function (k) { $('lg-' + k).value = ''; });
    EFB.toast('Entry added');
  });
  $('log-table').addEventListener('click', function (e) {
    var d = e.target.getAttribute('data-del'); if (d == null) return;
    if (!confirm('Delete this logbook entry?')) return;
    log.splice(+d, 1); store.set('logbook', log); renderLog();
  });
  $('lg-export').addEventListener('click', function () {
    var q = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var csv = 'Date,Aircraft,From,To,Total,Night,Instrument,Landings,Remarks\n' + log.map(function (e) { return [e.date, e.ac, e.from, e.to, e.time, e.night, e.inst, e.ldg, e.rem].map(q).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv); a.download = 'logbook.csv'; document.body.appendChild(a); a.click(); a.remove();
  });
  EFB.prefillLog = function (f) {
    $('lg-from').value = f.from; $('lg-to').value = f.to; $('lg-time').value = f.time; $('lg-rem').value = f.rem;
    EFB.show('logbook'); EFB.toast('Planned flight copied. Adjust the times and tap Add entry.');
  };
  renderLog();

  // ---------- Weight & Balance (your own page, loaded on first use to spare memory) ----------
  EFB.onShow('wb', function () { var f = $('wb-frame'); if (!f.getAttribute('src')) f.src = 'wb.html'; });

  // ---------- ScratchPad ----------
  var cv = $('pad'), g = cv.getContext('2d'), color = '#ffffff', drawing = false, lastPt = null, sized = false;
  var savePad = EFB.debounce(function () { try { localStorage.setItem('efb.pad', cv.toDataURL('image/png')); } catch (e) {} }, 800);
  function sizePad() {
    var w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (sized && cv.width === Math.round(w * dpr) && cv.height === Math.round(h * dpr)) return;
    var old = sized ? cv.toDataURL() : localStorage.getItem('efb.pad');
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); sized = true;
    if (old) { var im = new Image(); im.onload = function () { g.drawImage(im, 0, 0); }; im.src = old; }
  }
  function pt(e) { var r = cv.getBoundingClientRect(), s = cv.width / r.width; return { x: (e.clientX - r.left) * s, y: (e.clientY - r.top) * s, s: s }; }
  cv.addEventListener('pointerdown', function (e) { e.preventDefault(); drawing = true; lastPt = pt(e); });
  cv.addEventListener('pointermove', function (e) {
    if (!drawing) return; e.preventDefault();
    var p = pt(e), erase = color === 'erase';
    g.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    g.strokeStyle = erase ? '#000' : color; g.lineWidth = (erase ? 26 : 3) * p.s; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(lastPt.x, lastPt.y); g.lineTo(p.x, p.y); g.stroke(); lastPt = p;
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { cv.addEventListener(n, function () { if (drawing) { drawing = false; savePad(); } }); });
  document.querySelector('.pad-bar').addEventListener('click', function (e) {
    var c = e.target.getAttribute('data-color'); if (!c) return;
    color = c; var ps = document.querySelectorAll('.pen'), i; for (i = 0; i < ps.length; i++) ps[i].classList.toggle('active', ps[i] === e.target);
  });
  $('pad-clear').addEventListener('click', function () { if (!confirm('Clear the scratchpad?')) return; g.clearRect(0, 0, cv.width, cv.height); savePad(); });
  $('pad-tpl').addEventListener('click', function () {
    var s = cv.width / cv.clientWidth; g.globalCompositeOperation = 'source-over'; g.fillStyle = '#5b7a96'; g.font = 'bold ' + 20 * s + 'px -apple-system, Helvetica, Arial';
    ['ATIS', 'WIND', 'VIS', 'SKY', 'TEMP', 'ALT', 'RWY', '', 'C', 'R', 'A', 'F', 'T'].forEach(function (t, i) { g.fillText(t, 16 * s, (36 + i * 42) * s); });
    savePad();
  });
  EFB.onShow('pad', sizePad);
  window.addEventListener('resize', EFB.debounce(function () { if (EFB.view() === 'pad') sizePad(); }, 200));
})();
