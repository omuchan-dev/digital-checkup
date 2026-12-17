// diff-items.mjs: JS（または旧 items.json）の結果 JSON を golden.json と比べる。
// 使い方: node tests/tools/diff-items.mjs <result.json> [golden.json] [--allowed tests/allowed-diffs.json] [--limit 20] [--all] [--only prefix,prefix] [--only-re IDREGEX [--only-act ACTREGEX]]
//   result.json: { items, catdesc, catfix, device, ghost?, stats, actions|actionsSpec? }（JS の build() の結果を JSON にした物）
//   golden.json: 省略時 tests/fixtures/real/golden.json
// 比べ方
//   - items は id で突き合わせ（欠け = missing / 余り = extra）。id が連番（ghost-3, gh:7 …）でずれる分は、
//     数字を落とした id + name + value の2回戦で救う。
//   - 各 item は id / fixes / children 以外の「全キー」を比べる（status,name,value,note,howto,eol,group,cat,icon,lst,listhd,
//     kid,badge,nocount,w,sec,help ほか winget,ghost,grp,comp,part,header,sample,bt,sw）。null と「キー無し」は同じ扱い。
//   - children は再帰（id があれば id、無ければ name|value|何番目か）。fixes は (kind,label,desc,bulk,help) の多重集合（id は見ない）。
//   - 並び順: 突き合わせた id の並びが違えば "order" として1件（最初にずれた位置）。
//   - catdesc / catfix / device / ghost / stats / actions（(kind,label,desc,bulk) の多重集合。result に無ければ飛ばす）。
//   - tests/allowed-diffs.json に理由つきで書いた差は「許可」として数え、終了コードに影響させない。
// 終了コード: 許可されていない不一致が 1 件でもあれば 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TESTS = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const allowedPath = flag('--allowed', path.join(TESTS, 'allowed-diffs.json'));
const LIMIT = Number(flag('--limit', 20));
const ALL = args.includes('--all') && !!args.splice(args.indexOf('--all'), 1);
// --only-re <id の正規表現>: その id の item だけ比べる（ソフト系の切り分け用。catdesc/catfix/device/ghost/stats は比べない）。
// --only-act <正規表現>: actions も、その id の物だけ比べる（省略時は --only-re と同じ。actions を比べたくないときは --only-act '^$'）。
const ONLY_RE = flag('--only-re', null);
const ONLY_ACT = flag('--only-act', ONLY_RE);
const onlyRe = ONLY_RE ? new RegExp(ONLY_RE) : null, onlyActRe = ONLY_ACT ? new RegExp(ONLY_ACT) : null;
const ONLY = (flag('--only', '') || '').split(',').filter(Boolean); // 例: --only os,browser,router,dev,drv,lan,bt,jvn-dev,jvn-lan（id の先頭一致。items と device と catdesc/catfix の該当キーだけ比べる）
const GOLD_OPT = flag('--golden', null);
const [resPath, goldPos] = args;
const goldPath = GOLD_OPT || goldPos || path.join(TESTS, 'fixtures', 'real', 'golden.json');
if (!resPath) { console.error('usage: node diff-items.mjs <result.json> [golden.json] [--allowed file] [--limit N] [--all]'); process.exit(2); }
const rd = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const res = rd(resPath), gold = rd(goldPath);
if (onlyRe) {
  res.items = (res.items || []).filter((it) => onlyRe.test(String(it.id)));
  gold.items = (gold.items || []).filter((it) => onlyRe.test(String(it.id)));
  const fa = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => onlyActRe.test(k)));
  if (res.actions) res.actions = fa(res.actions);
  if (res.actionsSpec) res.actionsSpec = fa(res.actionsSpec);
  if (gold.actions) gold.actions = fa(gold.actions);
}
if (ONLY.length) {
  const keep = (it) => ONLY.some((p) => String(it.id).startsWith(p));
  gold.items = (gold.items || []).filter(keep); res.items = (res.items || []).filter(keep);
  const catKeys = new Set(ONLY.map((p) => ({ os: 'os', browser: 'os', router: 'lan', dev: 'dev', drv: 'dev', lan: 'lan', bt: 'bt', sec: 'sec', jvn: 'other' }[p.split('-')[0]])).filter(Boolean));
  for (const k of ['catdesc', 'catfix']) for (const o of [gold, res]) if (o[k]) o[k] = Object.fromEntries(Object.entries(o[k]).filter(([c]) => catKeys.has(c)));
  for (const o of [gold, res]) { delete o.stats; delete o.ghost; delete o.actions; delete o.actionsSpec; }
}
let allowed = [];
if (fs.existsSync(allowedPath)) {
  const a = rd(allowedPath);
  allowed = (Array.isArray(a) ? a : a.allow || []).map((e) => ({ ...e, _n: 0, _id: e.id ? new RegExp(e.id) : null }));
}

const SKIP = new Set(['id', 'fixes', 'children']);
const nz = (v) => (v === undefined ? null : v);
const canon = (v) => JSON.stringify(sortKeys(nz(v)));
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sortKeys(v[k]); return o; }
  return v;
}
const same = (a, b) => canon(a) === canon(b);

const mism = []; // {cat, kind, id, path, key, golden, js}
function add(m) {
  m.allowed = null;
  for (const e of allowed) {
    if (e.kind && e.kind !== m.kind) continue;
    if (e.cat && e.cat !== m.cat) continue;
    if (e.key && e.key !== '*' && e.key !== m.key) continue;
    if (e._id && !e._id.test(String(m.id ?? ''))) continue;
    if (e.golden !== undefined && !same(e.golden, m.golden)) continue;
    if (e.js !== undefined && !same(e.js, m.js)) continue;
    e._n++; m.allowed = e.reason || '(no reason)'; break;
  }
  mism.push(m);
}
// 文字列どうしの差は、最初に違う場所の前後を見せる
function around(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return null;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const w = (s) => (i > 30 ? '…' : '') + JSON.stringify(s.slice(Math.max(0, i - 30), i + 60)) + (s.length > i + 60 ? '…' : '');
  return [w(a), w(b)];
}
const brief = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s === undefined ? 'undefined' : (s.length > 140 ? s.slice(0, 140) + '…' : s); };

function fixKey(f) { return JSON.stringify([f.kind ?? null, f.label ?? null, f.desc ?? null, !!f.bulk, f.help ?? null]); }
function cmpFixes(g, j, ctx) {
  const cnt = (arr) => { const m = new Map(); for (const f of arr || []) m.set(fixKey(f), (m.get(fixKey(f)) || 0) + 1); return m; };
  const mg = cnt(g), mj = cnt(j);
  for (const k of new Set([...mg.keys(), ...mj.keys()])) {
    const a = mg.get(k) || 0, b = mj.get(k) || 0;
    if (a !== b) add({ ...ctx, kind: 'fixes', key: 'fixes', golden: a > b ? JSON.parse(k) : null, js: b > a ? JSON.parse(k) : null, note: `golden×${a} js×${b}` });
  }
}

function cmpObj(g, j, ctx) {
  for (const k of new Set([...Object.keys(g), ...Object.keys(j)])) {
    if (SKIP.has(k)) continue;
    if (!same(g[k], j[k])) add({ ...ctx, kind: 'key', key: k, golden: nz(g[k]), js: nz(j[k]) });
  }
  cmpFixes(g.fixes, j.fixes, ctx);
  cmpChildren(g.children || [], j.children || [], ctx);
}

function cmpChildren(gc, jc, ctx) {
  if (!gc.length && !jc.length) return;
  const keyOf = (arr) => { const seen = new Map(); return arr.map((c) => { const b = c.id != null ? 'id:' + c.id : `${c.name}|${c.value}`; const n = seen.get(b) || 0; seen.set(b, n + 1); return b + '#' + n; }); };
  const kg = keyOf(gc), kj = keyOf(jc);
  const mj = new Map(kj.map((k, i) => [k, i]));
  const pairedJ = new Set();
  gc.forEach((c, i) => {
    const jx = mj.get(kg[i]);
    const cc = { ...ctx, path: `${ctx.path}/children[${kg[i]}]` };
    if (jx === undefined) { add({ ...cc, kind: 'child-missing', key: 'children', golden: { name: c.name, value: c.value }, js: null }); return; }
    pairedJ.add(jx);
    cmpObj(c, jc[jx], cc);
  });
  jc.forEach((c, i) => { if (!pairedJ.has(i)) add({ ...ctx, path: `${ctx.path}/children[${kj[i]}]`, kind: 'child-extra', key: 'children', golden: null, js: { name: c.name, value: c.value } }); });
  const og = kg.filter((k) => mj.has(k)), oj = kj.filter((k) => kg.includes(k));
  const d = og.findIndex((k, i) => k !== oj[i]);
  if (d >= 0) add({ ...ctx, path: ctx.path + '/children', kind: 'order', key: 'children', golden: og[d], js: oj[d], note: `children の並びが ${d} 番目でずれる` });
}

// ---- items ----
const gItems = gold.items || [], jItems = res.items || [];
const jById = new Map(jItems.map((it, i) => [it.id, i]));
const loose = (it) => `${String(it.id).replace(/\d+/g, '#')}|${it.name}|${it.value}`;
const pairs = []; // [gi, ji]
const usedJ = new Set();
gItems.forEach((g, gi) => { const ji = jById.get(g.id); if (ji !== undefined && !usedJ.has(ji)) { pairs.push([gi, ji]); usedJ.add(ji); } });
const usedG = new Set(pairs.map((p) => p[0]));
const looseJ = new Map();
jItems.forEach((it, ji) => { if (!usedJ.has(ji)) { const k = loose(it); (looseJ.get(k) || looseJ.set(k, []).get(k)).push(ji); } });
gItems.forEach((g, gi) => { if (usedG.has(gi)) return; const l = looseJ.get(loose(g)); if (l && l.length) { const ji = l.shift(); pairs.push([gi, ji]); usedG.add(gi); usedJ.add(ji); } });
gItems.forEach((g, gi) => { if (!usedG.has(gi)) add({ cat: g.cat || '?', kind: 'missing', id: g.id, path: `items[${g.id}]`, key: 'id', golden: { name: g.name, value: g.value, status: g.status }, js: null }); });
jItems.forEach((it, ji) => { if (!usedJ.has(ji)) add({ cat: it.cat || '?', kind: 'extra', id: it.id, path: `items[${it.id}]`, key: 'id', golden: null, js: { name: it.name, value: it.value, status: it.status } }); });
for (const [gi, ji] of pairs) {
  const g = gItems[gi], j = jItems[ji];
  cmpObj(g, j, { cat: g.cat || '?', id: g.id, path: `items[${g.id}]` });
  if (g.id !== j.id) add({ cat: g.cat || '?', kind: 'id-serial', id: g.id, path: `items[${g.id}]`, key: 'id', golden: g.id, js: j.id });
}
{ // 並び（突き合わせた物だけ）
  const gOrd = pairs.slice().sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  const d = gOrd.findIndex((x, i) => i > 0 && x < gOrd[i - 1]);
  if (d >= 0) {
    const gi = pairs.slice().sort((a, b) => a[0] - b[0])[d][0];
    add({ cat: 'order', kind: 'order', id: gItems[gi].id, path: 'items', key: 'order', golden: `golden ${gi} 番目 ${gItems[gi].id}`, js: `js では ${gOrd[d]} 番目`, note: '並びがずれている' });
  }
}

// ---- 先頭のそのほか ----
for (const k of (onlyRe ? [] : ['catdesc', 'catfix', 'device', 'ghost', 'stats'])) {
  if (ONLY.length && (k === 'ghost' || k === 'stats')) continue;
  const g = nz(gold[k]), j = nz(res[k]);
  if (typeof g === 'object' && g && typeof j === 'object' && j && !Array.isArray(g)) {
    for (const kk of new Set([...Object.keys(g), ...Object.keys(j)])) if (!same(g[kk], j[kk])) add({ cat: k, kind: 'key', id: k, path: `${k}.${kk}`, key: kk, golden: g[kk], js: j[kk] });
  } else if (!same(g, j)) add({ cat: k, kind: 'key', id: k, path: k, key: k, golden: g, js: j });
}
const jAct = res.actions || res.actionsSpec;
if (jAct && gold.actions) {
  const key = (a) => JSON.stringify([a.kind ?? null, a.label ?? null, a.desc ?? null, !!a.bulk]);
  const cnt = (o) => { const m = new Map(); for (const a of Object.values(o)) m.set(key(a), (m.get(key(a)) || 0) + 1); return m; };
  const mg = cnt(gold.actions), mj = cnt(jAct);
  for (const k of new Set([...mg.keys(), ...mj.keys()])) { const a = mg.get(k) || 0, b = mj.get(k) || 0; if (a !== b) add({ cat: 'actions', kind: 'action', id: 'actions', path: 'actions', key: 'actions', golden: a > b ? JSON.parse(k) : null, js: b > a ? JSON.parse(k) : null, note: `golden×${a} js×${b}` }); }
} else if (!jAct && !ONLY.length) console.log('(result に actions が無いので actions の比較は飛ばしました)');

// ---- 表示 ----
const bad = mism.filter((m) => !m.allowed), ok = mism.filter((m) => m.allowed);
const per = {};
for (const m of mism) { const c = (per[m.cat] ||= { bad: 0, allowed: 0 }); m.allowed ? c.allowed++ : c.bad++; }
console.log(`golden items=${gItems.length}  result items=${jItems.length}  matched=${pairs.length}`);
console.log('カテゴリ別の不一致（許可されていない / 許可）:');
for (const [c, v] of Object.entries(per).sort()) console.log(`  ${c.padEnd(10)} ${String(v.bad).padStart(4)} / ${v.allowed}`);
if (!mism.length) console.log('  （なし）');
console.log(`合計 不一致 ${bad.length} 件、許可 ${ok.length} 件`);
const show = (ms, title) => { if (!ms.length) return; console.log(`\n${title}（先頭 ${Math.min(ms.length, ALL ? ms.length : LIMIT)} 件）`); ms.slice(0, ALL ? undefined : LIMIT).forEach((m, i) => { const ar = around(m.golden, m.js); console.log(`${i + 1}. [${m.cat}] ${m.kind} ${m.path} .${m.key}${m.note ? ' (' + m.note + ')' : ''}${m.allowed ? '  許可: ' + m.allowed : ''}\n     golden: ${ar ? ar[0] : brief(m.golden)}\n     js    : ${ar ? ar[1] : brief(m.js)}`); }); };
show(bad, '許可されていない不一致');
if (ALL) show(ok, '許可された不一致');
for (const e of allowed) if (!e._n) console.log(`\n(注意) 使われなかった allowed-diffs: ${JSON.stringify({ id: e.id, key: e.key, reason: e.reason })}`);
process.exit(bad.length ? 1 : 0);
