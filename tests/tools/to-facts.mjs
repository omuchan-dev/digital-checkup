// to-facts.mjs: tests/fixtures/real/* を、将来の JS 判定 `build(facts, ctx)`が受け取る形にする。（最初の版。判定担当が育ててよい）
//
//   import { toFacts } from './to-facts.mjs';
//   const { facts, ctx } = toFacts();              // 既定は tests/fixtures/real
//   const data = build(facts, ctx);                // web/judge/build.js
//   node tests/tools/to-facts.mjs --out x.json     // {facts, ctx} を書き出す（jvn が 19MB あるので --no-jvn も可）
//   node tests/tools/to-facts.mjs --summary        // 形の一覧だけ表示
//
// facts（PowerShell の collect が返す“事実”に相当）
//   device, windows, browsers, peripherals, router, lan, bluetooth, security  … 旧 report.json の同名キー。
//       ※ report.json の status/summary は旧 Python が付けた判定。JS 版は生の値から作り直すこと（比べる相手が golden）。
//   uninstall = {
//     entries: [{ handle:'k1', hive, view, sub, keyId, values:{DisplayName,…(生のレジストリ値)}, bpk, pdn,
//                 fs:{ exe, exeExists, loc, locExists, icon, iconExists, driveOk } }],   // HKLM64 → HKLM32 → HKCU の順
//     dependencies:{ deps, prov }, dependents:{ GUID:[…] }, vsProductCodes:[…]|null }
//       fs は旧 Python 版 が見たファイルの有無（凍結済み fs_exists.json）を、旧 exe_of/icon_path の移植で引いたもの。
//       %VAR% の展開は凍結した PC と同じ環境変数（process.env）を使う（別の PC では合わない）。
//   winget = { upgrade:[rows], list:[rows], upgradeRaw:'生の表', listRaw:'生の表' }
//       rows は旧 parse_winget / parse_winget_list の結果（JS のパーサーの正解）。JS 版は raw を自分でパースして rows と比べる。
//   session = { tried:['k12',…], needReinstall:{id:ver}, triedKeys:{keyId:time} }
// ctx（公開データ・日付・ルール）
//   today, eol, jvn(索引), rules:{fixes,software,routers,jvnAlias}, btsig:{company:{'<10進>':name},member:{…}（ライブの /api/public/btsig.json と同形）, companyIdsYaml, memberUuidsYaml（生 yaml）},
//   authroot(サムプリント), wgsearch(winget_candidates 相当), wgsearchCache(検索結果の控え), now
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.resolve(HERE, '..', 'fixtures', 'real');

const decBytes = (o) => {
  if (Array.isArray(o)) return o.map(decBytes);
  if (o && typeof o === 'object') {
    const k = Object.keys(o);
    if (k.length === 1 && k[0] === '__bytes__') return Buffer.from(o.__bytes__, 'hex').toString('latin1');
    return Object.fromEntries(k.map((x) => [x, decBytes(o[x])]));
  }
  return o;
};

// ---- 旧 Python 版の exe_of / icon_path / _abs_win / expandvars の移植（fs の引き当て用） ----
const expandvars = (s) => s.replace(/%([^%]+)%/g, (m, n) => { const k = Object.keys(process.env).find((x) => x.toLowerCase() === n.toLowerCase()); return k ? process.env[k] : m; });
const absWin = (p) => /^[A-Za-z]:[\\/]/.test(p || '');
const CMD_EXE = /^\s*(?:"([^"]+)"|(.+?\.(?:exe|bat|cmd|com))(?=\s|$))/i;
function exeOf(cmd) {
  cmd = expandvars((cmd || '').trim());
  const m = CMD_EXE.exec(cmd);
  if (!m) return null;
  const p = (m[1] || m[2] || '').trim().replace(/^"|"$/g, '');
  return absWin(p) ? p : null;
}
function iconPath(v) {
  v = expandvars((v || '').trim());
  if (v.startsWith('"')) v = v.slice(1).split('"')[0];
  else v = v.replace(/,\s*-?\d+\s*$/, '');
  v = v.trim();
  return absWin(v) ? v : '';
}

// 旧 Python 版の _sig_table の移植。ライブの /api/public/btsig.json（ps/fetch/btsig.ps1）と同じ形 { company:{'<10進>':name}, member:{…} } を作る（生 yaml も残す）
export function parseSigYaml(txt, key) {
  const t = {};
  const re = new RegExp(key + ":\\s*0x([0-9A-Fa-f]+)\\s*\\n\\s*name:\\s*(?:'((?:[^']|'')*)'|\"([^\"]*)\"|([^\\r\\n]+))", 'g');
  for (const m of txt.matchAll(re)) t[String(parseInt(m[1], 16))] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/''/g, "'").trim();
  return t;
}
const btsigOf = (c, m) => ({ company: parseSigYaml(c, 'value'), member: parseSigYaml(m, 'uuid'), companyIdsYaml: c, memberUuidsYaml: m });

export function toFacts(dir = FIXTURES, { jvn = true } = {}) {
  const J = (n) => decBytes(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
  const T = (n) => fs.readFileSync(path.join(dir, n), 'utf8');
  const rep = J('report.json');
  const un = J('uninstall_full.json');
  const deps = J('msi_dependencies.json');
  const exists = J('fs_exists.json');
  const sess = J('session.json');
  const today = J('today.json');

  const instDate = new Map();
  for (const it of rep.software?.items || []) { const k = it.name + '\u0000' + it.version; if (!instDate.has(k)) instDate.set(k, it.installDate || ''); }
  const ents = [];
  let n = 0;
  const pool = new Map();
  for (const e of un.allEntries) (pool.get(e.sub) || pool.set(e.sub, []).get(e.sub)).push(e);
  for (const [hive, view] of un.order) {
    const k = `${hive}:${view}`;
    for (const sub of un.subs[k] || []) {
      const v = un.values[`${k}:${sub}`];
      if (!v) continue;
      const s = (x) => String(v[x] ?? '').trim();
      // sub 名はハイブをまたいで重複しうる。_all_entries も同じ順（HKLM64, HKLM32, HKCU）で DisplayName のある物だけ並ぶので、順に当てる
      const extra = s('DisplayName') ? (pool.get(sub) || []).shift() || {} : {};
      const exe = exeOf(s('UninstallString') || s('QuietUninstallString'));
      const loc = expandvars(s('InstallLocation')).trim().replace(/^"|"$/g, '');
      const icon = iconPath(s('DisplayIcon'));
      const ex = (p) => (p && p in exists ? exists[p] : null);
      // InstallDate: 旧 report.software.items（DisplayName+DisplayVersion で引く）から。ライブの collect/uninstall.ps1 は values に InstallDate を持つ
      const values = { ...v, InstallDate: v.DisplayName ? (instDate.get(v.DisplayName + '\u0000' + v.DisplayVersion) ?? '') : '' };
      ents.push({
        handle: 'k' + (++n), hive, view, sub, keyId: `${hive}:${view}:${sub}`, values,
        bpk: extra.bpk ?? '', pdn: extra.pdn ?? '',
        fs: { exe, exeExists: ex(exe), loc, locExists: ex(loc), icon, iconExists: ex(icon), driveOk: exe ? ex(exe.slice(0, 3)) : null, iconDriveOk: icon ? ex(icon.slice(0, 3)) : null },
      });
    }
  }
  const triedKeys = sess.tried || {};
  const facts = {
    device: rep.device, windows: rep.windows, browsers: rep.browsers, peripherals: rep.peripherals,
    router: rep.router, lan: rep.lan, bluetooth: rep.bluetooth, security: rep.security,
    uninstall: { entries: ents, dependencies: deps.dependencies, dependents: deps.dependents, vsProductCodes: J('vs_product_codes.json') },
    winget: { upgrade: J('winget_upgrade.json'), list: J('winget_list.json'), upgradeRaw: T('winget_upgrade.txt'), listRaw: T('winget_list.txt') },
    session: { tried: ents.filter((e) => e.keyId in triedKeys).map((e) => e.handle), needReinstall: sess.needReinstall || {}, triedKeys },
  };
  const rules = {};
  for (const [k, f] of [['fixes', 'fixes.json'], ['software', 'software.json'], ['routers', 'routers.json'], ['jvnAlias', 'jvn_alias.json']]) rules[k] = J('rules/' + f);
  const ctx = {
    today: today.today, now: today.nowUtc, eol: J('eol_all.json'), rules,
    jvn: jvn ? J('jvn_index.json') : null,
    btsig: btsigOf(T('bt_company_ids.yaml'), T('bt_member_uuids.yaml')),
    authroot: J('authroot_thumbs.json'), wgsearch: J('wgsearch_candidates.json'), wgsearchCache: J('winget_search.json'),
  };
  // 凍結した uninstall_full には InstallDate が無い（旧 freeze の取りこぼし）。旧 report.json から補う。PS の収集は InstallDate を含める
  {
    const m = new Map((rep.software?.items || []).map((x) => [x.name + '\u0000' + x.version, x.installDate]));
    for (const e of facts.uninstall.entries) {
      const v = e.values;
      if (v.DisplayName && v.InstallDate === undefined) v.InstallDate = m.get(String(v.DisplayName) + '\u0000' + String(v.DisplayVersion ?? '')) || '';
    }
  }
  return { facts, ctx };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2);
  const out = a.includes('--out') ? a[a.indexOf('--out') + 1] : null;
  const { facts, ctx } = toFacts(FIXTURES, { jvn: !a.includes('--no-jvn') });
  if (out) { fs.writeFileSync(out, JSON.stringify({ facts, ctx })); console.log('wrote', out); }
  if (a.includes('--summary') || !out) {
    const sh = (o) => (Array.isArray(o) ? `[${o.length}]` : o && typeof o === 'object' ? `{${Object.keys(o).slice(0, 12).join(',')}}` : typeof o);
    console.log('facts:'); for (const [k, v] of Object.entries(facts)) console.log(' ', k.padEnd(12), sh(v));
    console.log('  uninstall.entries', facts.uninstall.entries.length, ' winget.upgrade', facts.winget.upgrade?.length, ' winget.list', facts.winget.list?.length, ' session.tried', facts.session.tried.length);
    console.log('ctx:'); for (const [k, v] of Object.entries(ctx)) console.log(' ', k.padEnd(14), sh(v));
  }
}
