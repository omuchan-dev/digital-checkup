// ghost.js: 旧 Python 版 の「判定」の部分（レジストリもファイルも読まない）。
// 入力は PS が集めた事実 facts.uninstall = { entries:[{handle,hive,view,sub,keyId,values,bpk,pdn,fs}], dependencies:{deps,prov}, dependents, vsProductCodes }。
//   fs = { exe, exeExists, loc, locExists, icon, iconExists, driveOk, iconDriveOk? }（ファイルの有無の事実。null / 未定義は「ある」＝消さない側）。
//   iconDriveOk（DisplayIcon のドライブが生きているか）が無いときは「分からない」ので nothing-left は残骸にしない。
import { item, cmpStr, pyLower, pairKey } from './common.js';
import { pyStrip, pyStr } from './winget.js';

export const SAFE_SUB = /^[A-Za-z0-9_.{}()+,[\] \-]{1,120}$/u;
export const ABS_WIN = /^[A-Za-z]:[\\/]/u;
const GUID36 = /^(\{[0-9A-Fa-f-]{36}\})_/u;

const entriesOf = (facts) => ((facts && facts.uninstall && facts.uninstall.entries) || []);
const s_ = (v, k) => pyStrip(pyStr(v[k]));
const notHidden = (x) => ['0', ''].includes(pyStr(x) || '0');
const ex = (x) => (x === null || x === undefined ? true : !!x); // 調べられない = 「ある」

/** v: 値の辞書、fs: ファイルの有無の事実。「残骸」なら理由の短い文字列、そうでなければ null。 */
export function classify(v, fs = {}) {
  const s = (k) => s_(v, k);
  if (!s('DisplayName')) return null;
  if (!notHidden(v.SystemComponent)) return null;
  if (s('ParentKeyName') || s('ReleaseType')) return null; // 更新プログラム等
  if (!notHidden(v.WindowsInstaller)) return null; // MSI は Windows Installer 側にも登録がある
  const cmd = s('UninstallString') || s('QuietUninstallString');
  const low = pyLower(cmd + ' ' + s('ModifyPath'));
  if (low.includes('msiexec') || low.includes('rundll32')) return null;
  const loc = fs.loc !== undefined ? fs.loc : s('InstallLocation').replace(/^"+|"+$/gu, '');
  if (loc && (!ABS_WIN.test(loc) || ex(fs.locExists))) return null; // 場所が分からない・まだある
  const ico = fs.icon || '';
  if (cmd) {
    const exe = fs.exe;
    if (!exe || !ex(fs.driveOk) || ex(fs.exeExists)) return null;
    if (ico && ex(fs.iconExists)) return null; // アプリ本体のアイコンの元が残っている = 本体がある
    return 'uninstaller-missing';
  }
  // 命令が無い: アイコンの指す先も無いときだけ（アイコンの記載が無い物は決めつけない）
  if (s('ModifyPath')) return null;
  const idok = fs.iconDriveOk !== undefined ? fs.iconDriveOk : false;
  if (!ico || !ex(idok) || ex(fs.iconExists)) return null;
  return 'nothing-left';
}

const identOf = (v) => [pyStr(v.DisplayName), pyStr(v.DisplayVersion)];

/** 残骸の一覧。{hive, view, sub, name, version, reason, handle, keyId}。名前（strip・lower）の昇順。 */
export function scanGhosts(facts) {
  const live = new Set(); let ghosts = [];
  for (const e of entriesOf(facts)) {
    const v = e.values || {};
    if (!pyStrip(pyStr(v.DisplayName))) continue;
    const [name, version] = identOf(v);
    const why = SAFE_SUB.test(e.sub) ? classify(v, e.fs || {}) : null;
    if (why) ghosts.push({ hive: e.hive, view: e.view, sub: e.sub, name, version, reason: why, handle: e.handle, keyId: e.keyId });
    else live.add(pairKey(name, version));
  }
  ghosts = ghosts.filter((g) => !live.has(pairKey(g.name, g.version)));
  return ghosts.map((g, i) => [g, i]).sort((a, b) => cmpStr(pyLower(pyStrip(a[0].name)), pyLower(pyStrip(b[0].name))) || a[1] - b[1]).map((x) => x[0]);
}

/** UninstallString のアンインストーラー本体（.exe）が無いか（旧 exe_missing）。msiexec・分からない形は false。 */
export function exeMissing(cmd, fs = {}) {
  const c = pyStrip(pyStr(cmd));
  const m = /^"([^"]+\.exe)"/iu.exec(c) || /^(\S+\.exe)(?![\p{L}\p{N}_])/iu.exec(c);
  if (!m) return false;
  const p = fs.exe;
  if (!p || /(^|\\)msiexec\.exe$/iu.test(p) || !/^[A-Za-z]:\\/u.test(p)) return false;
  if (!p.toLowerCase().endsWith('.exe')) return false;
  return fs.exeExists === false;
}

/** Map<pairKey(DisplayName, DisplayVersion), [キー]>。一覧に出る物（SystemComponent でない物）だけ。行ごとの「アンインストール」「一覧から消す」用。 */
export function index(facts) {
  const out = new Map();
  for (const e of entriesOf(facts)) {
    if (!SAFE_SUB.test(e.sub)) continue;
    const v = e.values || {};
    if (!pyStrip(pyStr(v.DisplayName))) continue;
    if (!notHidden(v.SystemComponent)) continue;
    const [name, version] = identOf(v);
    const g = { hive: e.hive, view: e.view, sub: e.sub, name, version, cmd: !!pyStrip(pyStr(v.UninstallString)),
      gone: exeMissing(v.UninstallString, e.fs || {}), handle: e.handle, keyId: e.keyId };
    const k = pairKey(name, version);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(g);
  }
  return out;
}

/** 一覧の登録すべて。[{sub, name, version, publisher, hidden, bpk, pdn}]（DisplayName のある物） */
export function allEntries(facts) {
  const out = [];
  for (const e of entriesOf(facts)) {
    const v = e.values || {};
    const q = (n) => pyStr(v[n]);
    const nm = pyStrip(q('DisplayName'));
    if (!nm) continue;
    out.push({ sub: e.sub, name: nm, version: pyStrip(q('DisplayVersion')), publisher: pyStrip(q('Publisher')),
      hidden: !['', '0'].includes(q('SystemComponent')), bpk: String(e.bpk || '').toUpperCase(), pdn: pyStrip(String(e.pdn || '')), handle: e.handle });
  }
  return out;
}

/** 旧 Python 版の _uninstall_entries の移植：HKLM の 64/32 だけ。[{name, guid, hidden, msi, handle}] */
export function uninstallEntries(facts) {
  const out = [];
  for (const e of entriesOf(facts)) {
    if (e.hive !== 'HKLM') continue;
    const v = e.values || {};
    const name = v.DisplayName;
    if (!name) continue;
    out.push({ name: String(name), guid: e.sub, hidden: !['0', ''].includes(String(v.SystemComponent || 0)),
      msi: !['0', ''].includes(String(v.WindowsInstaller || 0)), handle: e.handle });
  }
  return out;
}

/** 一覧に出ない部品（SystemComponent）の「元のアプリ」。Map<pairKey(部品の名前, バージョン), 元のアプリの名前>。分かる物だけ。 */
export function parents(facts) {
  const ents = allEntries(facts);
  const vis = ents.filter((e) => !e.hidden);
  const bySub = new Map(vis.map((e) => [e.sub.toUpperCase(), e.name]));
  const byBpk = new Map(vis.filter((e) => e.bpk).map((e) => [e.bpk, e.name]));
  const vsInst = (vis.find((e) => e.name === 'Microsoft Visual Studio Installer') || {}).name || null;
  const dep = (facts.uninstall && facts.uninstall.dependencies) || {};
  const deps = dep.deps || {}, prov = dep.prov || {};

  const viaDeps = (code, depth = 0, seen = new Set()) => {
    for (const d of deps[code] || []) {
      if (seen.has(d)) continue;
      seen.add(d);
      if (bySub.has(d)) return bySub.get(d);
      if (byBpk.has(d)) return byBpk.get(d);
      if (d.startsWith('VS.') && vsInst) return vsInst;
      const nxt = d in prov ? prov[d] : (d.startsWith('{') ? d : null);
      if (nxt && depth < 5) {
        if (bySub.has(nxt)) return bySub.get(nxt);
        const r = viaDeps(nxt, depth + 1, seen);
        if (r) return r;
      }
    }
    return null;
  };

  const fam = new Map();
  for (const e of vis) {
    const m = GUID36.exec(e.sub);
    if (m) { const k = pairKey(m[1].toUpperCase(), e.version); if (!fam.has(k)) fam.set(k, []); fam.get(k).push(e.name); }
  }
  const out = new Map();
  for (const e of ents) {
    if (!e.hidden) continue;
    let par = null;
    if (e.pdn && vis.some((v) => v.name === e.pdn)) par = e.pdn;
    if (!par) par = viaDeps(e.sub.toUpperCase());
    if (!par) {
      const m = GUID36.exec(e.sub);
      const c = m ? fam.get(pairKey(m[1].toUpperCase(), e.version)) : null;
      if (c && c.length === 1) par = c[0];
    }
    if (!par && e.publisher && e.version) {
      let best = null;
      for (const v of vis) {
        if (v.publisher === e.publisher && v.version === e.version && e.name.startsWith(v.name.replace(/\s*\([^)]*\)\s*$/u, '') + ' ')) {
          if (best === null || [...v.name].length > [...best].length) best = v.name;
        }
      }
      par = best;
    }
    if (par && par !== e.name) out.set(pairKey(e.name, e.version), par);
  }
  return out;
}

/** 「消えたアプリの残り」の行・actions・まとめ情報（旧 Python 版の ghost_part の後半）。ghosts は scanGhosts の結果。 */
export function ghostRows(ghosts) {
  const rows = [], acts = {};
  if (!ghosts.length) return { rows, acts, info: null };
  ghosts.forEach((g, n) => {
    const nm = pyStrip(g.name), ver = pyStrip(g.version);
    const fid = `gh:${n}`;
    const desc = `「${nm}」を「インストールされているアプリ」の一覧から消します。先にバックアップ（.reg）を作ります。ファイルや他の設定には触りません。`;
    acts[fid] = { kind: 'ghost_remove', label: '一覧から消す', desc, bulk: false, keys: [g], ref: g.handle };
    const it = item(`ghost-${n}`, 'アプリ', nm, ver || '-', 'ghost', '本体のファイルが見つかりません。アンインストールできない一覧の残りです。', null, '');
    it.ghost = true;
    it.fixes = [{ id: fid, kind: 'ghost_remove', label: '一覧から消す', desc, bulk: false }];
    rows.push(it);
  });
  acts['ghost:all'] = { kind: 'ghost_remove', label: '残りをまとめて消す', bulk: false, keys: ghosts, ref: ghosts.map((g) => g.handle),
    desc: `消えたアプリの残り ${ghosts.length}件を一覧から消します。先にバックアップ（.reg）を作ります。` };
  const info = { id: 'ghost:all', label: '残りをまとめて消す', n: ghosts.length, names: ghosts.map((g) => pyStrip(g.name)) };
  return { rows, acts, info };
}
