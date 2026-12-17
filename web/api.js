/* PowerShell 側（ps/server.ps1）との通信。URL の /t/<token>/ をそのまま引き継ぐ。
   何もブラウザには保存しない（localStorage / IndexedDB / Cache API は使わない）。
   DC.build(facts, ctx) などは live.js（ES module）が定義する。 */
(function () {
  'use strict';
  var DC = window.DC = window.DC || {};
  var m = /^\/t\/([0-9a-f]{16,})\//.exec(location.pathname);
  DC.base = m ? '/t/' + m[1] + '/api' : null;
  DC.facts = null;   // 最後の /api/collect の facts（メモリだけ）
  DC.errors = {};
  // live.js（ES module。judge/build.js を読み込む）が読み終わると resolve する。読み込めない（CSP などで止まる）ときは 20 秒で reject
  DC.ready = new Promise(function (res, rej) { DC._ready = res; setTimeout(function () { rej(new Error('judge/*.js を読み込めませんでした')); }, 20000); });
  DC.info = {};
  if (!DC.base) { window.HOMECHECK_API = null; return; }   // file:// などで開いた：#demo だけ動く
  window.HOMECHECK_API = { base: DC.base, dry: false, bulk: 0, checking: true };

  function parse(r) {
    return r.text().then(function (t) {
      var j = null;
      try { j = t ? JSON.parse(t) : {}; } catch (e) { throw new Error('HTTP ' + r.status); }
      if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
      return j;
    });
  }
  DC.get = function (path) {
    return fetch(DC.base + path, { cache: 'no-store', credentials: 'same-origin' }).then(parse);
  };
  DC.post = function (path, obj) {
    return fetch(DC.base + path, {
      method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj || {})
    }).then(parse);
  };
  DC.bye = function () {
    try { fetch(DC.base + '/bye', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) { /* ignore */ }
  };
  DC.loadInfo = function () {
    return DC.get('/info').then(function (i) { DC.info = i; window.HOMECHECK_API.dry = !!i.dry; return i; })
      .catch(function () { return {}; });
  };
})();
