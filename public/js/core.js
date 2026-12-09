// Shared helpers, storage and tab switching. Plain scripts (no build step) so old iPad Safari runs it as-is.
var EFB = (function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function api(path) {
    return fetch('/api/' + path).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j && j.error ? j.error : 'Request failed'); return j; });
    });
  }
  var toastTimer;
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.add('hidden'); }, ms || 3500);
  }
  var store = {
    get: function (k, def) { try { var v = localStorage.getItem('efb.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set: function (k, v) { try { localStorage.setItem('efb.' + k, JSON.stringify(v)); } catch (e) { toast('Could not save: storage is full or disabled'); } }
  };
  function debounce(fn, ms) { var t; return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); }; }
  function pad(n, w) { n = String(Math.round(n)); while (n.length < w) n = '0' + n; return n; }
  function hdg(d) { var v = Math.round(d) % 360; if (v <= 0) v += 360; return pad(v, 3) + '°'; }
  function hm(min) { min = Math.round(min); return Math.floor(min / 60) + ':' + pad(min % 60, 2); }
  function zulu(ms) { var d = new Date(ms); return pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2) + 'Z'; }
  function catClass(c) { return (c === 'VFR' || c === 'MVFR' || c === 'IFR' || c === 'LIFR') ? c : 'UNK'; }
  function catBadge(c) { return '<span class="cat ' + catClass(c) + '">' + esc(c || 'N/A') + '</span>'; }

  var shown = {}, current = 'map';
  function show(view) {
    current = view;
    var vs = document.querySelectorAll('.view'), i;
    for (i = 0; i < vs.length; i++) vs[i].classList.toggle('active', vs[i].id === 'view-' + view);
    var bs = document.querySelectorAll('#tabs button');
    for (i = 0; i < bs.length; i++) bs[i].classList.toggle('active', bs[i].getAttribute('data-view') === view);
    if (shown[view]) shown[view]();
  }
  document.addEventListener('DOMContentLoaded', function () {
    $('tabs').addEventListener('click', function (e) { var v = e.target.getAttribute('data-view'); if (v) show(v); });
    if (!store.get('ack', false)) {
      $('disclaimer').classList.remove('hidden');
      $('disc-ok').addEventListener('click', function () { store.set('ack', true); $('disclaimer').classList.add('hidden'); });
    }
  });

  return { $: $, esc: esc, api: api, toast: toast, store: store, debounce: debounce, pad: pad, hdg: hdg, hm: hm, zulu: zulu, catBadge: catBadge, catClass: catClass, show: show, onShow: function (v, fn) { shown[v] = fn; }, view: function () { return current; } };
})();
