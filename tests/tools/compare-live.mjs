// compare-live.mjs: compares LIVE facts (ps/collect/*.ps1 via the running server's /api/collect) with the frozen data in
// tests/fixtures/real (what tests/tools/to-facts.mjs derives from the old Python output).
// Parts covered: device, windows, browsers, uninstall, winget, peripherals  (+ public data: eol, oui, authroot, btsig, jvn_index).
//
//   node tests/tools/compare-live.mjs --spawn                  # starts ps/server.ps1 -NoElevate -NoOpen on a free port, runs, stops it
//   node tests/tools/compare-live.mjs --url http://127.0.0.1:PORT/t/TOKEN/   # use a running server
//   node tests/tools/compare-live.mjs --facts live.json        # a saved /api/collect response (--save live.json writes one)
//   options: --parts a,b,c   (default: the six above)   --public   (also fetch eol/oui/authroot/btsig)   --jvn  (also jvn_index; minutes the 1st time)
// Differences are expected where the data changed since the freeze (a new Windows build, installed apps, free disk space, winget upgrades...).
// FAIL = the shape is wrong (missing keys / wrong types / wrong ordering rule); DIFF = same shape, different value (informational).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toFacts, parseSigYaml, FIXTURES } from './to-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const arg = (n, d = null) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : (process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? true : process.argv[i + 1]); };
const MINE = ['device', 'windows', 'browsers', 'uninstall', 'winget', 'peripherals'];
const parts = (arg('parts') && arg('parts') !== true ? String(arg('parts')).split(',') : MINE);

let fails = 0, diffs = 0;
const FAIL = (m) => { fails++; console.log('  FAIL ' + m); };
const DIFF = (m) => { diffs++; console.log('  diff ' + m); };
const OK = (m) => console.log('  ok   ' + m);
const j = (x) => JSON.stringify(x);
const same = (a, b) => j(a) === j(b);

// ---- HTTP (node:http so that Origin / Content-Type can be set freely) ----
function req(base, method, p, body) {
  const u = new URL(base);
  return new Promise((res, rej) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname.replace(/\/$/, '') + p, method,
      headers: { Host: `127.0.0.1:${u.port}`, ...(data ? { Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (rs) => {
      const ch = []; rs.on('data', (c) => ch.push(c)); rs.on('end', () => res({ status: rs.statusCode, body: Buffer.concat(ch).toString('utf8') }));
    });
    r.on('error', rej); r.setTimeout(900000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data); r.end();
  });
}

let child = null;
async function startServer() {
  const port = 8800 + Math.floor(Math.random() * 90);
  child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'ps', 'server.ps1'), '-NoElevate', '-NoOpen', '-Port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  return await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('server did not start: ' + buf)), 30000);
    child.stdout.on('data', (d) => { buf += d; const m = /URL: (http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+\/)/.exec(buf); if (m) { clearTimeout(t); res(m[1]); } });
    child.on('exit', () => rej(new Error('server exited: ' + buf)));
  });
}
function stopServer() { if (child && child.pid) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } } }

// ---- shape comparison: same keys / same JSON types, recursively on the first element of arrays ----
const ty = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
function shapeDiff(live, frozen, p, out, opt = {}) {
  if (frozen === undefined) return;
  const tl = ty(live), tf = ty(frozen);
  if (tl !== tf && !(tl === 'null' || tf === 'null')) { out.push(`${p}: type ${tl} (live) vs ${tf} (frozen)`); return; }
  if (tl === 'object' && tf === 'object') {
    const kl = Object.keys(live), kf = Object.keys(frozen);
    if (opt.noKeys?.includes(p)) return;
    for (const k of kf) if (!(k in live) && !(opt.ignore || []).includes(p + '.' + k)) out.push(`${p}.${k}: missing in live`);
    for (const k of kl) if (!(k in frozen)) out.push(`${p}.${k}: only in live`);
    for (const k of kl) if (k in frozen) shapeDiff(live[k], frozen[k], p + '.' + k, out, opt);
  } else if (tl === 'array' && tf === 'array' && live.length && frozen.length) shapeDiff(live[0], frozen[0], p + '[]', out, opt);
}

// ---- main ----
let base = arg('url'), resp;
try {
  if (arg('facts') && arg('facts') !== true) resp = JSON.parse(fs.readFileSync(arg('facts'), 'utf8'));
  else {
    if (!base || base === true) base = await startServer();
    console.log('server:', base.replace(/t\/[0-9a-f]+/, 't/<token>'));
    const t0 = Date.now();
    const r = await req(base, 'POST', '/api/collect', { parts });
    if (r.status !== 200) throw new Error('collect HTTP ' + r.status + ' ' + r.body);
    resp = JSON.parse(r.body);
    console.log(`collect wall time ${Date.now() - t0} ms`);
    if (arg('save') && arg('save') !== true) fs.writeFileSync(arg('save'), r.body);
  }

  console.log('parts:', parts.map((n) => `${n}=${resp.parts[n]?.ok ? 'ok' : 'FAILED'}(${resp.parts[n]?.ms}ms)`).join(' '));
  for (const [k, v] of Object.entries(resp.errors || {})) if (parts.includes(k)) FAIL(`collector ${k} error: ${v}`);
  const L = resp.facts;
  const { facts: F } = toFacts(FIXTURES, { jvn: false });
  const rep = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'report.json'), 'utf8'));

  // handles must never leak a registry path outside the opaque 'k<n>' (the table lives in server memory)
  if (L.uninstall) for (const e of L.uninstall.entries) if (!/^k\d+$/.test(e.handle)) FAIL('bad handle ' + e.handle);

  // ---------------- device ----------------
  if (L.device) {
    console.log('device'); const o = []; shapeDiff(L.device, F.device, 'device', o, { ignore: ['device.status'] });
    o.length ? o.forEach(FAIL) : OK('shape = frozen (minus status)');
    for (const k of ['name', 'maker', 'model', 'cpu', 'ramGB', 'os', 'osVersion', 'build']) same(L.device[k], F.device[k]) ? OK(`${k} = ${j(L.device[k])}`) : DIFF(`${k}: live ${j(L.device[k])} frozen ${j(F.device[k])}`);
    L.device.disk.total === F.device.disk.total ? OK(`disk total ${L.device.disk.total} GB (free ${L.device.disk.free}, frozen ${F.device.disk.free})`) : DIFF('disk ' + j(L.device.disk) + ' vs ' + j(F.device.disk));
  }
  // ---------------- windows ----------------
  if (L.windows) {
    console.log('windows'); const o = []; shapeDiff(L.windows, F.windows, 'windows', o, { ignore: ['windows.status', 'windows.summary', 'windows.eol', 'windows.daysLeft'] });
    o.filter((x) => !x.includes('productName')).length ? o.filter((x) => !x.includes('productName')).forEach(FAIL) : OK('shape = frozen (status/summary/eol/daysLeft are judged in JS; extra productName)');
    for (const k of ['os', 'build', 'displayVersion', 'edition', 'ubr', 'cycle']) same(L.windows[k], F.windows[k]) ? OK(`${k} = ${j(L.windows[k])}`) : DIFF(`${k}: live ${j(L.windows[k])} frozen ${j(F.windows[k])}`);
  }
  // ---------------- browsers ----------------
  if (L.browsers) {
    console.log('browsers'); const o = [];
    const fi = F.browsers.items.map(({ browser, installed, version }) => (installed ? { browser, installed, version } : { browser, installed }));
    shapeDiff(L.browsers.items.find((x) => x.installed) || {}, fi.find((x) => x.installed) || {}, 'browsers.items[]', o);
    o.length ? o.forEach(FAIL) : OK('item shape = frozen {browser,installed,version} (latestMajor/behind/status are judged in JS)');
    same(L.browsers.items.map((x) => x.browser), fi.map((x) => x.browser)) ? OK('browser order chrome,edge,firefox') : FAIL('browser order ' + j(L.browsers.items.map((x) => x.browser)));
    for (let i = 0; i < fi.length; i++) same(L.browsers.items[i], fi[i]) ? OK(j(fi[i])) : DIFF(`live ${j(L.browsers.items[i])} frozen ${j(fi[i])}`);
  }
  // ---------------- peripherals ----------------
  if (L.peripherals) {
    console.log('peripherals'); const o = []; shapeDiff(L.peripherals, F.peripherals, 'peripherals', o, { ignore: ['peripherals.status', 'peripherals.summary'] });
    o.length ? o.forEach(FAIL) : OK('shape = frozen (minus status/summary)');
    const A = L.peripherals.items, B = F.peripherals.items;
    A.length === L.peripherals.count ? OK('count = items.length') : FAIL('count mismatch');
    A.length === B.length ? OK(`count ${A.length}`) : DIFF(`count live ${A.length} frozen ${B.length}`);
    const cmp = (x, y) => (x.class || '').localeCompare ? ((x.class || '') < (y.class || '') ? -1 : (x.class || '') > (y.class || '') ? 1 : (x.name || '') < (y.name || '') ? -1 : (x.name || '') > (y.name || '') ? 1 : 0) : 0;
    A.every((x, i) => i === 0 || cmp(A[i - 1], x) <= 0) ? OK('sorted by (class, name) ordinal') : FAIL('not sorted by (class,name)');
    const key = (x) => j([x.class, x.name, x.manufacturer, x.status, x.driverProvider, x.driverVersion, x.driverDate]);
    const sa = new Map(), sb = new Map();
    for (const x of A) sa.set(key(x), (sa.get(key(x)) || 0) + 1);
    for (const x of B) sb.set(key(x), (sb.get(key(x)) || 0) + 1);
    let onlyL = 0, onlyF = 0; for (const [k, n] of sa) onlyL += Math.max(0, n - (sb.get(k) || 0)); for (const [k, n] of sb) onlyF += Math.max(0, n - (sa.get(k) || 0));
    onlyL === 0 && onlyF === 0 ? OK('all rows identical (class,name,manufacturer,status,driver*)') : DIFF(`rows only in live ${onlyL}, only in frozen ${onlyF}`);
  }
  // ---------------- uninstall ----------------
  if (L.uninstall) {
    console.log('uninstall'); const U = L.uninstall, FU = F.uninstall;
    const o = []; shapeDiff(U, FU, 'uninstall', o, { noKeys: ['uninstall.dependencies.deps', 'uninstall.dependencies.prov', 'uninstall.dependents'] });
    o.length ? o.forEach(FAIL) : OK('shape = to-facts uninstall');
    U.entries.length === FU.entries.length ? OK(`entries ${U.entries.length}`) : DIFF(`entries live ${U.entries.length} frozen ${FU.entries.length}`);
    const byL = new Map(U.entries.map((e) => [e.keyId, e])), byF = new Map(FU.entries.map((e) => [e.keyId, e]));
    const onlyL = [...byL.keys()].filter((k) => !byF.has(k)), onlyF = [...byF.keys()].filter((k) => !byL.has(k));
    onlyL.length || onlyF.length ? DIFF(`keys only live ${onlyL.length} [${onlyL.slice(0, 3)}] only frozen ${onlyF.length} [${onlyF.slice(0, 3)}]`) : OK('same key set');
    // order: keys common to both must appear in the same relative order
    const ordL = U.entries.map((e) => e.keyId).filter((k) => byF.has(k)), ordF = FU.entries.map((e) => e.keyId).filter((k) => byL.has(k));
    same(ordL, ordF) ? OK('same order (HKLM64, HKLM32, HKCU; registry enumeration order)') : FAIL('entry order differs');
    U.entries.every((e, i) => e.handle === 'k' + (i + 1)) ? OK('handles k1..k' + U.entries.length) : FAIL('handles not sequential');
    let vd = 0, fd = 0, bd = 0; const ex = [];
    for (const [k, e] of byL) {
      const f = byF.get(k); if (!f) continue;
      for (const n of Object.keys(f.values)) if (!same(e.values[n], f.values[n])) { vd++; if (ex.length < 4) ex.push(`${k}.${n}: live ${j(e.values[n])} frozen ${j(f.values[n])}`); }
      if (e.bpk !== f.bpk || e.pdn !== f.pdn) bd++;
      for (const n of ['exe', 'loc', 'icon']) if (e.fs[n] !== f.fs[n] && !(n === 'loc' && false)) fd++;
      for (const n of ['exeExists', 'locExists', 'iconExists', 'driveOk', 'iconDriveOk']) if (f.fs[n] !== null && f.fs[n] !== undefined && e.fs[n] !== f.fs[n]) { fd++; if (ex.length < 6) ex.push(`${k}.fs.${n}: live ${e.fs[n]} frozen ${f.fs[n]}`); }
    }
    vd === 0 ? OK('values (13 incl. InstallDate) identical for common keys') : DIFF(`${vd} value differences, e.g. ${ex.slice(0, 3).join(' | ')}`);
    bd === 0 ? OK('bpk/pdn identical') : DIFF(bd + ' bpk/pdn differences');
    fd === 0 ? OK('fs paths and (frozen non-null) exists answers identical') : DIFF(`${fd} fs differences, e.g. ${ex.filter((x) => x.includes('.fs.')).slice(0, 3).join(' | ')}`);
    const nn = U.entries.filter((e) => e.fs.exe && e.fs.exeExists === null).length;
    nn === 0 ? OK('exe exists answered for every exe') : FAIL(nn + ' exe without exists answer');
    const kd = Object.keys(U.dependencies.deps).length, kp = Object.keys(U.dependencies.prov).length, kt = Object.keys(U.dependents).length;
    console.log(`  deps ${kd}/${Object.keys(FU.dependencies.deps).length} prov ${kp}/${Object.keys(FU.dependencies.prov).length} dependents ${kt}/${Object.keys(FU.dependents).length} (live/frozen)`);
    same(U.dependencies.deps, FU.dependencies.deps) ? OK('dependencies.deps identical') : DIFF('dependencies.deps differ');
    same(U.dependencies.prov, FU.dependencies.prov) ? OK('dependencies.prov identical') : DIFF('dependencies.prov differ');
    same(U.dependents, FU.dependents) ? OK('dependents identical') : DIFF('dependents differ');
    for (const [k, v] of Object.entries(U.dependencies.deps)) if (!Array.isArray(v)) { FAIL('deps value not array: ' + k); break; }
    const vl = U.vsProductCodes, vf = FU.vsProductCodes;
    same(vl, vf) ? OK(`vsProductCodes identical (${vl?.length})`) : (Array.isArray(vl) === Array.isArray(vf) ? DIFF(`vsProductCodes live ${vl?.length} frozen ${vf?.length}`) : FAIL(`vsProductCodes live ${j(vl)?.slice(0, 40)} frozen ${vf?.length}`));
    // software.items (old report.software) is derivable from entries: count (name,version) pairs
    const seen = new Set(); for (const e of U.entries) if (e.values.DisplayName) seen.add(e.values.DisplayName + '\0' + e.values.DisplayVersion);
    seen.size === rep.software.count ? OK(`derivable software.count = ${seen.size}`) : DIFF(`derivable software.count live ${seen.size} frozen ${rep.software.count}`);
  }
  // ---------------- winget ----------------
  if (L.winget) {
    console.log('winget'); const W = L.winget, FW = F.winget;
    const o = []; shapeDiff(W, FW, 'winget', o, { ignore: [] });
    o.filter((x) => !/upgradeRc|listRc|\.ok/.test(x)).length ? o.filter((x) => !/upgradeRc|listRc|\.ok/.test(x)).forEach(FAIL) : OK('shape = to-facts winget (+ ok, upgradeRc, listRc)');
    W.ok ? OK('winget ok, rc ' + W.upgradeRc + '/' + W.listRc) : FAIL('winget not ok');
    for (const [n, a, b] of [['upgrade', W.upgrade, FW.upgrade], ['list', W.list, FW.list]]) {
      if (!Array.isArray(a)) { FAIL(n + ' rows not an array'); continue; }
      same(a, b) ? OK(`${n} rows identical (${a.length})`) : DIFF(`${n} rows live ${a.length} frozen ${b.length}; only-live ids [${a.filter((x) => !b.some((y) => y.id === x.id)).map((x) => x.id).slice(0, 4)}] only-frozen [${b.filter((x) => !a.some((y) => y.id === x.id)).map((x) => x.id).slice(0, 4)}]`);
    }
    /[█▒░\b]/.test(W.upgradeRaw + W.listRaw) ? FAIL('raw text still has spinner/progress noise') : OK('raw text has no spinner/progress noise');
    /名前|Name/.test(W.listRaw.split('\n')[0]) ? OK('listRaw starts with the table header (decoded as UTF-8)') : FAIL('listRaw first line: ' + j(W.listRaw.slice(0, 60)));
    const first = (t) => t.split('\r\n').slice(0, 2).join('|').replace(/\s+/g, ' ');
    first(W.upgradeRaw) === first(FW.upgradeRaw) ? OK('upgradeRaw header lines identical to frozen') : DIFF('upgradeRaw header ' + first(W.upgradeRaw) + ' vs ' + first(FW.upgradeRaw));
  }

  // ---------------- public data ----------------
  const names = []; if (arg('public')) names.push('eol', 'oui', 'authroot', 'btsig'); if (arg('jvn')) names.push('jvn_index');
  if (names.length && !base) FAIL('public checks need --url/--spawn');
  for (const nme of names) {
    console.log('public ' + nme + '.json'); const t0 = Date.now();
    const r = await req(base, 'GET', `/api/public/${nme}.json`);
    if (r.status !== 200) { FAIL(`HTTP ${r.status} ${r.body.slice(0, 80)}`); continue; }
    const ms = Date.now() - t0, d = JSON.parse(r.body); console.log(`  ${(r.body.length / 1e6).toFixed(1)} MB in ${ms} ms`);
    const frozenJson = (f) => JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8'));
    if (nme === 'eol') {
      const fz = frozenJson('eol_all.json'), kl = Object.keys(d), kf = Object.keys(fz);
      OK(`products live ${kl.length} frozen ${kf.length}; missing in live ${kf.filter((k) => !(k in d)).length}`);
      kf.filter((k) => !(k in d)).length > kf.length * 0.05 ? FAIL('too many products missing') : 0;
      const bad = kl.filter((k) => !Array.isArray(d[k]) || d[k].some((r) => typeof r.cycle !== 'string' || !('eol' in r)));
      bad.length ? FAIL('bad rows in ' + bad.slice(0, 3)) : OK('rows are {cycle:string, eol:false|true|date}');
      same(d.windows?.slice(0, 3), fz.windows?.slice(0, 3)) ? OK('windows rows identical (first 3)') : DIFF('windows rows differ: ' + j(d.windows?.slice(0, 2)) + ' vs ' + j(fz.windows?.slice(0, 2)));
      same(d.chrome?.[0], fz.chrome?.[0]) ? OK('chrome latest identical') : DIFF('chrome latest ' + j(d.chrome?.[0]) + ' vs ' + j(fz.chrome?.[0]));
    } else if (nme === 'oui') {
      const t = {}; for (const l of fs.readFileSync(path.join(FIXTURES, 'oui.csv'), 'utf8').split(/\r?\n/)) { const m = /^[^,]*,([0-9A-Fa-f]{6}),(?:"((?:[^"]|"")*)"|([^,]*))/.exec(l); if (m) t[m[1].toUpperCase()] = (m[2] !== undefined ? m[2].replace(/""/g, '"') : m[3]).trim(); }
      let diff = 0; for (const k of Object.keys(t)) if (d[k] !== t[k]) diff++;
      OK(`entries live ${Object.keys(d).length} frozen(regex) ${Object.keys(t).length}; differing ${diff}`);
      diff > Object.keys(t).length * 0.02 ? FAIL('oui differs a lot') : 0;
    } else if (nme === 'authroot') {
      const fz = new Set(frozenJson('authroot_thumbs.json')); const lv = new Set(d);
      Array.isArray(d) && d.every((x) => /^[0-9a-f]{40}$/.test(x)) ? OK('array of 40-hex lowercase') : FAIL('not an array of thumbprints');
      const common = [...fz].filter((x) => lv.has(x)).length;
      OK(`thumbprints live ${lv.size} frozen ${fz.size} common ${common}`); common < fz.size * 0.9 ? FAIL('low overlap') : 0;
      same(d, [...d].sort()) ? OK('sorted') : FAIL('not sorted');
    } else if (nme === 'btsig') {
      const c = parseSigYaml(fs.readFileSync(path.join(FIXTURES, 'bt_company_ids.yaml'), 'utf8'), 'value'), m = parseSigYaml(fs.readFileSync(path.join(FIXTURES, 'bt_member_uuids.yaml'), 'utf8'), 'uuid');
      let dc = 0; for (const k of Object.keys(c)) if (d.company[k] !== c[k]) dc++;
      OK(`company live ${Object.keys(d.company).length} frozen ${Object.keys(c).length} differing ${dc}; member live ${Object.keys(d.member).length} frozen ${Object.keys(m).length}`);
      dc > Object.keys(c).length * 0.05 ? FAIL('company table differs a lot') : 0;
    } else if (nme === 'jvn_index') {
      const fz = frozenJson('jvn_index.json'); const o2 = []; shapeDiff(d, fz, 'jvn', o2);
      o2.length ? o2.forEach(FAIL) : OK('shape = old jvn_index.json {years,built,entries:[{id,d,aff:[{v,p,ver}]}]}');
      OK(`entries live ${d.entries.length} frozen ${fz.entries.length}; years ${j(d.years)} built ${d.built}`);
      const fm = new Map(fz.entries.map((e) => [e.id, e])); let common = 0, eq = 0;
      for (const e of d.entries) { const f = fm.get(e.id); if (f) { common++; if (same(f, e)) eq++; } }
      OK(`common ids ${common}, identical entries ${eq}`); eq < common * 0.98 ? FAIL('entries differ from the Python index') : 0;
    }
  }

  // ---------------- consumption: the live facts slot into toFacts() ----------------
  const merged = { ...F }; for (const n of parts) if (L[n]) merged[n] = L[n];
  const need = ['device', 'windows', 'browsers', 'peripherals', 'uninstall', 'winget'];
  const miss = need.filter((n) => merged[n] === undefined || merged[n] === null);
  miss.length ? FAIL('merged facts missing ' + miss) : OK_('merged live+frozen facts have all keys; JSON round-trips (' + (JSON.stringify(merged).length / 1e6).toFixed(1) + ' MB)');
  function OK_(m) { console.log('\n' + '  ok   ' + m); }
} catch (e) { FAIL(String(e.stack || e)); } finally { stopServer(); }
console.log(`\n${fails} FAIL, ${diffs} diff`);
process.exit(fails ? 1 : 0);
