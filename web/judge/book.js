// book.js: 旧 Python 版 の Book（「直す」ボタンの下ごしらえ）と annotate（行ごとの fixes）。
// Book.actions は Python と同じ中身（argvs・keys・uri などの実行内容も持つ。テストと、PS 側の表を作る材料）。
// ★ページに渡すのは publicActions(actions) の結果だけ：{id, kind, label, desc, bulk, ref}。argv やレジストリのキーはページに出さない。
//   ref = PS が事実に付けたハンドル（winget の行 wu<n>/wl<n>、Uninstall の登録 k<n>）か、固定の名前（set:… / tool:… / url:… / ins:… / wsl:update）。
//   reg_remove / ghost_remove / msi_uninstall など複数のキーを対象にするものは ref が配列。
import { pyLower, pairKey, cmpVer } from './common.js';
import { WINGET_ID, Matcher, parseWinget, parseWingetList, pyStrip, pyRstrip, pyRe, truthy } from './winget.js';
import { loadCandidates } from './wgsearch.js';
import { index as ghostIndex, uninstallEntries } from './ghost.js';

/** ページに出してはいけない（PS だけが持つ）action のフィールド */
export const SERVER_ONLY = new Set(['argvs', 'keys', 'uri', 'tool', 'url', 'browser', 'profile', 'ext', 'store', 'match_id', 'avail', 'app', 'title', 'names']);

/** ページ用の actions：{id: {id, kind, label, desc, bulk, ref}} */
export function publicActions(actions) {
  const out = {};
  for (const [id, a] of Object.entries(actions || {})) out[id] = { id, kind: a.kind, label: a.label, desc: a.desc, bulk: !!a.bulk, ref: a.ref !== undefined ? a.ref : id };
  return out;
}

const lstripSet = (s, set) => { let i = 0; while (i < s.length && set.includes(s[i])) i++; return s.slice(i); };
const shownOf = (row) => `${lstripSet(row.ver, '<> ')} → ${row.avail}`;
const appOf = (s) => pyStrip(String(s).replace(/…+$/u, ''));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const MSIEXEC = 'C:\\Windows\\System32\\msiexec.exe'; // PS 側で %SystemRoot% から組み直す（ここは表示用）
const GUID = pyRe('^\\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\\}$');

// ---- 実行内容の組み立て（PS だけが持つ。ここは Python と同じ形を作っておく） ----
export function upgradeArgv(row) {
  const a = ['winget', 'upgrade', '--id', row.id, '--exact'];
  if (row.src !== 'winget') a.push('--source', row.src);
  return a.concat(['--silent', '--accept-source-agreements', '--accept-package-agreements']);
}
export function installArgv(wid) {
  return ['winget', 'install', '--id', wid, '--exact', '--silent', '--accept-source-agreements', '--accept-package-agreements'];
}
export function uninstallArgv(row, pin = false) {
  const a = ['winget', 'uninstall', '--id', row.id, '--exact'];
  if (pin && row.ver && /^[0-9][\w.+\-]*$/u.test(row.ver)) a.push('--version', row.ver); // 同じ ID が複数入っているときは、その行のバージョンだけ消す
  if (row.src !== 'winget') a.push('--source', row.src);
  return a.concat(['--silent', '--accept-source-agreements']);
}
export function msiArgv(guid, ignoreDeps = false) {
  return [MSIEXEC, '/x', guid, ...(ignoreDeps ? ['IGNOREDEPENDENCIES=ALL'] : []), '/passive', '/norestart'];
}

export class Book {
  constructor() {
    this.actions = {};
    this.needReinstall = {}; // {winget id: その時の新しいバージョン}（セッション。PS のメモリ）
    this.listRows = [];
  }

  /** 前回「入れ方が違う」で更新に失敗した物だけ。アンインストール → 新しいバージョンを入れる。 */
  reinstall(row) {
    if (!row || !WINGET_ID.test(row.id) || this.needReinstall[row.id] !== row.avail) return null;
    const shown = `${lstripSet(row.ver, '<> ')} → ${row.avail}`;
    const a = installArgv(row.id);
    if (row.src !== 'winget') a.splice(5, 0, '--source', row.src);
    return this.add('rei:' + row.id, 'winget_reinstall', `入れ直す（${shown}）`,
      `winget で ${row.id} をアンインストールしてから、新しいバージョンを入れます。途中で失敗すると、アプリが消えたままになることがあります。`, false,
      { argvs: [uninstallArgv(row, this.listRows.filter((r) => r.id === row.id).length > 1), a], title: `${appOf(row.name) || row.id}（入れ直し ${shown}）`, ref: row.ref });
  }

  add(id, kind, label, desc, bulk = false, spec = {}) {
    let a = this.actions[id];
    if (!a) a = this.actions[id] = { kind, label, desc, bulk: false, ref: id, ...spec };
    a.bulk = a.bulk || bulk;
    return { id, kind, label, desc, bulk };
  }

  /** winget に登録のある物：winget uninstall（確認のあと実行し、終わったらチェックし直す）。 */
  uninstall(row, name, pin = false, keys = null) {
    if (!row || !WINGET_ID.test(row.id)) return null;
    const app = appOf(name || row.name) || row.id;
    return this.add('wgu:' + row.id + (pin ? ':' + row.ver : ''), 'winget_uninstall', 'アンインストール',
      `winget で「${app}」（${row.id}）をアンインストールします。設定やデータが残るかどうかはアプリによります。`, false,
      { argvs: [uninstallArgv(row, pin)], match_id: row.id, app, title: `${app}（アンインストール）`, keys: keys || [], ref: row.ref });
  }

  upgrade(row, bulk = true, short = false) {
    if (!WINGET_ID.test(row.id)) return null;
    const shown = shownOf(row);
    return this.add('upg:' + row.id, 'winget_upgrade', short ? '更新する' : `更新する（${shown}）`,
      `winget で ${row.id} を更新します（${shown}）。`, bulk,
      { argvs: [upgradeArgv(row)], match_id: row.id, avail: row.avail, app: appOf(row.name), title: `${appOf(row.name) || row.id}（${shown}）`, ref: row.ref });
  }

  install(ids, label, desc) {
    ids = ids.filter((i) => WINGET_ID.test(i));
    if (!ids.length) return null;
    return this.add('ins:' + ids.join('+'), 'winget_install', label, desc, false, { argvs: ids.map(installArgv) });
  }

  settings(key, uri, label, desc) { return this.add('set:' + key, 'open_settings', label, desc, false, { uri }); }

  /** Windows の管理ツールを開くだけ（何を開くかは PS 側の固定の表で決める）。 */
  tool(key, label, desc) { return this.add('tool:' + key, 'open_tool', label, desc, false, { tool: key }); }

  /** そのプロフィールで拡張機能のストアのページを開く（ページの「削除」で消せる）。 */
  extPage(browser, profile, extId, store, pname) {
    if (!['Chrome', 'Edge'].includes(browser) || !['chrome', 'edge'].includes(store) || !/^[a-p]{32}$/u.test(extId || '')
      || !/^(?:Default|Profile \d{1,3})$/u.test(profile || '')) return null;
    return this.add(`ext:${browser}:${profile}:${extId}`, 'open_ext', `${pname} で開く`,
      `${browser} の「${pname}」で、この拡張機能のストアのページを開きます。「削除」を押すと消せます。`, false, { browser, profile, ext: extId, store });
  }

  /** プロフィールを丸ごと消す（フォルダはごみ箱へ、Local State は控えを取ってから書き換え）。 */
  profileRemove(browser, profile, pname, current = false) {
    if (!['Chrome', 'Edge'].includes(browser) || !/^(?:Default|Profile \d{1,3})$/u.test(profile || '')) return null;
    return this.add(`pdel:${browser}:${profile}`, 'profile_remove', 'このプロフィールを消す',
      `${browser} のプロフィール「${pname}」を消します。` + (current ? 'いま使っているプロフィールです。' : '')
      + 'ブックマーク・保存したパスワード・履歴・拡張機能・ログイン状態がこの PC から消えます（Google などに同期していた分は、アカウント側に残ります）。'
      + `フォルダはごみ箱へ移すので、ごみ箱から戻せます。${browser} を全部閉じてから押してください。`, false, { browser, profile });
  }

  /** ストアに無い拡張: そのプロフィールのブラウザを開くだけ（アドレス欄に chrome://extensions と入れてもらう）。 */
  browserProfile(browser, profile, pname) {
    if (!['Chrome', 'Edge'].includes(browser) || !/^(?:Default|Profile \d{1,3})$/u.test(profile || '')) return null;
    const scheme = browser === 'Edge' ? 'edge' : 'chrome';
    return this.add(`prof:${browser}:${profile}`, 'open_ext', `${pname} を開く`,
      `${browser} の「${pname}」を開きます。アドレス欄に ${scheme}://extensions と入れると拡張機能の画面が出ます。`, false, { browser, profile, ext: '', store: '' });
  }

  url(key, url, label, desc) { return this.add('url:' + key, 'open_url', label, desc, false, { url }); }
}
// Python 名の別名（旧 Python 版 の移植が snake_case のまま呼んでもよいように）
Book.prototype.ext_page = Book.prototype.extPage;
Book.prototype.profile_remove = Book.prototype.profileRemove;
Book.prototype.browser_profile = Book.prototype.browserProfile;

// ---- .NET / Node の後継 ----
function dotnetKinds(entries, cycle) {
  const pat = new RegExp('(?<![\\p{Nd}.])' + escapeRe(cycle) + '\\.\\p{Nd}', 'u');
  const kinds = new Set();
  for (const e of entries) {
    const n = e.name;
    if (!n.includes('.NET') || !pat.test(n)) continue;
    if (/Targeting|Templates|Toolset|Manifest|Workload|AppHost|Host FX/u.test(n)) continue;
    if (pyRe('\\bSDK \\d').test(n)) kinds.add('sdk');
    else if (n.includes('Desktop Runtime')) kinds.add('desktop');
    else if (/\.NET (Core )?Runtime - /u.test(n)) kinds.add('runtime');
  }
  return kinds.size ? kinds : new Set(['runtime']);
}
function dotnetHas(entries, kind, major) {
  const pat = { sdk: new RegExp(`\\.NET SDK ${major}\\.`, 'u'), desktop: new RegExp(`Desktop Runtime ${major}\\.`, 'u'), runtime: new RegExp(`\\.NET Runtime - ${major}\\.`, 'u') }[kind];
  return entries.some((e) => pat.test(e.name));
}

/** 本体（一覧に出る物）が消えて、一覧に出ない MSI のコンポーネントだけ残った古い .NET。
 *  entries = ghost.uninstallEntries(facts)、deps = facts.uninstall.dependents、vsCodes = facts.uninstall.vsProductCodes（配列か null）。 */
export function dotnetOrphans(book, cycle, entries, deps, vsCodes) {
  const pat = new RegExp('(?<![\\p{Nd}.])' + escapeRe(cycle) + '\\.\\p{Nd}', 'u');
  const mine = entries.filter((e) => pat.test(e.name) && (e.name.includes('.NET') || e.name.includes('Windows Desktop Runtime')));
  if (!mine.length || mine.some((e) => !e.hidden)) return []; // 一覧に出ている物があれば、そこから消せる
  const parts = new Map(); const handleOf = new Map();
  for (const e of mine) if (e.msi && GUID.test(e.guid)) { parts.set(e.guid.toUpperCase(), e.name); handleOf.set(e.guid.toUpperCase(), e.handle); }
  deps = deps || {};
  const held = new Set([...parts.keys()].filter((g) => (deps[g] || []).some((d) => d.startsWith('VS.'))));
  const codes = vsCodes === undefined ? null : vsCodes;
  const codeSet = codes === null ? null : new Set(codes);
  const vs = new Map([...held].filter((g) => codeSet === null || codeSet.has(g)).map((g) => [g, parts.get(g)]));
  const free = [...parts.entries()].filter(([g]) => !vs.has(g)).map((x, i) => [x, i])
    .sort((a, b) => (a[0][1] < b[0][1] ? -1 : a[0][1] > b[0][1] ? 1 : 0) || a[1] - b[1]).map((x) => x[0]);
  const fixes = [];
  if (free.length) {
    fixes.push(book.add(`msix:dotnet-${cycle}`, 'msi_uninstall', `古い .NET ${cycle} のコンポーネントを消す（${free.length}件）`,
      `「インストールされているアプリ」に出ない .NET ${cycle} のコンポーネントを、Windows のアンインストーラー（msiexec）で消します。`
      + `${cycle} を使っているアプリは起動しなくなります。\n・` + free.map(([, n]) => n).join('\n・'), false,
      { argvs: free.map(([g]) => msiArgv(g, held.has(g))), title: `.NET ${cycle} のコンポーネント`, ref: free.map(([g]) => handleOf.get(g)) }));
  }
  if (vs.size) {
    fixes.push(book.tool('vsinstaller', 'Visual Studio Installer を開く',
      `Visual Studio が使っているコンポーネントです（${vs.size}件）。Visual Studio Installer で、入っている Visual Studio の`
      + `「変更」→「個別のコンポーネント」を開き、.NET Core ${cycle} のチェックを外して「変更」を押すと消えます。`));
  }
  return fixes;
}

const major_ = (s) => { const m = /^\p{Nd}+/u.exec(s || ''); return m ? parseInt(m[0], 10) : null; };

/** サポート切れ（soft-<製品>-<cycle>）の後継。[fix か null, 一言] */
export function successor(book, it, rules, entries) {
  const m = pyRe('^soft-([a-z0-9\\-]+?)-([\\d.]+)$').exec(it.id);
  if (!m) return [null, null];
  const [, prod, cyc] = m;
  const rule = ((rules && rules.eol_successors) || {})[prod];
  if (!rule) return [null, 'winget に後継の入れ方を登録していないので、提供元のサイトで新しいバージョンを入れてください。'];
  if (prod === 'dotnet') {
    const major = rule.major;
    const need = [...dotnetKinds(entries, cyc)].sort().filter((k) => !dotnetHas(entries, k, major));
    if (!need.length) return [null, rule.note];
    const ids = need.map((k) => rule.ids[k]);
    const fix = book.install(ids, `新しいバージョン（${rule.label}）を入れる`, 'winget で ' + ids.join('、') + ' を入れます。古いバージョンは消えません。');
    return [fix, rule.note];
  }
  if (prod === 'nodejs') {
    const cur = major_(cyc);
    if (entries.some((e) => /^Node\.js/u.test(e.name) && (major_(e.version) || 0) > (cur || 0))) return [null, '新しいバージョンは入っています。' + rule.note];
    const fix = book.install(rule.ids, `新しいバージョン（${rule.label}）を入れる`, 'winget で ' + rule.ids.join('、') + ' を入れます。');
    return [fix, rule.note];
  }
  return [null, null];
}

function addNote(it, text) {
  if (text) it.note = pyStrip(pyRstrip(String(it.note || '')) + '\n' + text);
}

function isPrivateIp(ip) { // Python の ipaddress.ip_address(x).is_private（不正な文字列は false）
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(ip);
  if (m) {
    const o = m.slice(1).map((x, i) => (x.length > 1 && x[0] === '0' ? NaN : Number(x)));
    if (o.some((x) => !(x >= 0 && x <= 255))) return false;
    const [a, b, c, d] = o;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0 && c === 0 && d <= 7) || (a === 192 && b === 0 && c === 0 && (d === 170 || d === 171)) || (a === 192 && b === 0 && c === 2)
      || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 240;
  }
  if (/^[0-9a-fA-F:.]+$/u.test(ip) && ip.includes(':')) {
    const l = ip.toLowerCase();
    return l === '::1' || l === '::' || /^f[cd][0-9a-f]{2}:/u.test(l) || /^fe[89ab][0-9a-f]:/u.test(l);
  }
  return false;
}

/** items に fixes をつけ、[actions（id → 実行内容）, 統計] を返す。items は破壊的に直す（Python と同じ）。
 *  rep = {…facts, software:{items}}（rep.winget・rep.uninstall・rep.session・rep.router を読む）。 */
export function annotate(items, rep, rules, routerSrc, ctx) {
  const w = rep.winget || {};
  const stamp = (rs, p) => rs.map((r, i) => ({ ...r, ref: r.ref !== undefined ? r.ref : p + i }));
  let rows = typeof w.upgradeRaw === 'string' ? parseWinget(w.upgradeRaw) : (w.upgrade === undefined ? null : w.upgrade);
  let listRows = typeof w.listRaw === 'string' ? parseWingetList(w.listRaw) : (w.list === undefined ? null : w.list);
  if (rows) rows = stamp(rows, 'wu');
  if (listRows) listRows = stamp(listRows, 'wl');
  const book = new Book();
  book.listRows = listRows || [];
  book.needReinstall = (rep.session && rep.session.needReinstall) || {};
  const noInstall = (rep.session && rep.session.noInstall) || {};
  let cands;
  try { cands = loadCandidates(ctx || { wgsearch: rep.wgsearch }); } catch (e) { cands = new Map(); }
  let regIndex, tried = new Set(), triedKeys = {};
  try {
    regIndex = ghostIndex(rep);
    tried = new Set((rep.session && rep.session.tried) || []);
    triedKeys = (rep.session && rep.session.triedKeys) || {};
  } catch (e) { regIndex = new Map(); }
  const wasTriedKey = (g) => tried.has(g.handle) || (g.keyId !== undefined && g.keyId in triedKeys);
  let nUnreg = 0;
  const mt = new Matcher(rows);
  const lm = listRows !== null ? new Matcher(listRows) : null; // 登録あり（最新も含む）
  let nReg = 0;
  const registered = (name, ver) => !!(lm && (lm.rowFor(name, ver) || mt.rowFor(name, ver)));
  const regKeys = (it, name) => { const v = it.value || ''; return regIndex.get(pairKey(name, v === '-' ? '' : v)) || []; };

  /** 「その他のアプリ」の行：アンインストール（一覧に出る登録があれば）、一覧から消す（押しても残った・命令が無い・アンインストーラーが無い物だけ） */
  const uninstFixes = (it, name, fixes, launch = true) => {
    const keys = regKeys(it, name);
    if (keys.length) {
      nUnreg += 1;
      const k = nUnreg;
      const gone = keys.every((g) => g.cmd && g.gone);
      const hasCmd = keys.some((g) => g.cmd && !g.gone);
      const wasTried = keys.some(wasTriedKey);
      if (gone) addNote(it, 'アンインストーラーが見つかりません。');
      if (hasCmd && launch) {
        const kk = keys.filter((g) => g.cmd).slice(0, 1);
        fixes.push(book.add(`uns:${k}`, 'launch_uninstall', 'アンインストール', `「${name}」のアンインストーラーを起動します。画面の案内に従ってください。`, false,
          { keys: kk, ref: kk.map((g) => g.handle)[0] }));
      }
      if (wasTried) addNote(it, 'アンインストールしても一覧に残っています。エラーで消せなかったときは「一覧から消す」を使ってください。');
      else if (!hasCmd && !gone) addNote(it, 'アンインストールの命令が登録されていないので、「インストールされているアプリ」からも消せません。');
      if (wasTried || !hasCmd) {
        fixes.push(book.add(`unreg:${k}`, 'reg_remove', '一覧から消す',
          `「${name}」を「インストールされているアプリ」の一覧から消します。登録だけを消すので、ファイルは残ります。先にバックアップ（.reg）を作ります（ダブルクリックで戻せます）。`, false,
          { keys, ref: keys.map((g) => g.handle) }));
      }
    }
  };

  const entries = (rep.software && rep.software.items) || [];
  const uentries = uninstallEntries(rep);
  const wgOk = rows !== null;
  const stats = { wingetRows: (rows || []).length, wingetMatched: 0, wingetOk: wgOk, wingetListRows: (listRows || []).length, wingetListOk: listRows !== null };
  let gw = String((rep.router && rep.router.gateway) || '');
  gw = gw && isPrivateIp(gw) ? gw : '';
  const matchedIds = new Set();

  for (const it of items) {
    const st = it.status, iid = it.id || '', name = it.name || '';
    const fixes = []; let reason = null;
    const needs = st === 'warn' || st === 'bad';
    if (iid === 'os') {
      if (needs) fixes.push(book.settings('windowsupdate', rules.settings.windows_update, 'Windows Update を開く', '設定の Windows Update を開きます。'));
    } else if (iid === 'router') {
      if (needs) {
        if (gw) fixes.push(book.url('router-admin', `http://${gw}/`, '管理画面を開く', 'ルーターの管理画面を既定のブラウザで開きます（ログインはこのツールでは行いません）。'));
        if (!fixes.length) reason = 'ゲートウェイを特定できませんでした。';
      }
    } else if (iid.startsWith('browser-')) {
      if (needs) {
        for (const wid of (rules.browsers || {})[iid] || []) {
          const r = mt.byId.get(wid);
          if (r) {
            const f = book.upgrade(r, true);
            if (f) { fixes.push(f); matchedIds.add(r.id); break; }
          }
        }
        if (!fixes.length) reason = 'winget の更新一覧に出ていません。設定のバージョン情報から更新してください。';
      }
    } else if (iid.startsWith('soft-')) {
      if (needs) {
        const [f, why0] = successor(book, it, rules, entries);
        let why = why0;
        if (f) fixes.push(f);
        const mDn = /^soft-dotnet-([\d.]+)$/u.exec(iid);
        if (mDn) {
          const o = dotnetOrphans(book, mDn[1], uentries, (rep.uninstall || {}).dependents, (rep.uninstall || {}).vsProductCodes);
          fixes.push(...o);
          if (o.some((x) => x.kind === 'open_tool')) {
            why = (why || '') + `\nVisual Studio が使っているコンポーネントです。Visual Studio Installer の「変更」→「個別のコンポーネント」で .NET Core ${mDn[1]} のチェックを外すと消せます。`;
          }
        }
        addNote(it, why);
      }
    } else if (iid.startsWith('jvn-sw-')) {
      if (needs) {
        if (/Windows Subsystem for Linux|Linux 用 Windows サブシステム/u.test(name)) {
          fixes.push(book.add('wsl:update', 'wsl_update', 'WSL を更新する', 'wsl --update を実行します。', false, { argvs: [['wsl', '--update']] }));
        } else {
          const r = mt.rowFor(name, it.value);
          if (r) {
            const f = book.upgrade(r, true);
            if (f) {
              fixes.push(f);
              const rei = book.reinstall(r); if (rei) fixes.push(rei);
              matchedIds.add(r.id);
              addNote(it, `\n新しいバージョン ${r.avail} があります。`);
            }
          }
          if (!fixes.length) {
            reason = !wgOk ? 'winget が使えません。' : '';
            it.howto = 'winget では更新できません。提供元サイトで最新版が手にはいるかご確認ください。';
            if (!registered(name, it.value)) uninstFixes(it, name, fixes);
          }
        }
      }
    } else if (iid.startsWith('sw-')) {
      // 判定の材料は無い物。winget に新しいバージョンがあれば更新ボタン（グループ分けは regroupSoftware）
      const r = mt.rowFor(name, it.value);
      const f = r ? book.upgrade(r, true, true) : null;
      if (!r && !registered(name, it.value)) {
        const c = cands.get(pairKey(name, it.value));
        // winget の方が古いときは出さない（入っている物より古い版は MSI が「新しい版がある」で失敗する）
        if (c && WINGET_ID.test(c.id) && Object.prototype.hasOwnProperty.call(noInstall, c.id)) {
          // 押したが winget が上書きを断った（インストールスコープが machine と user で違う等）：アンインストールしてから入れるボタンに替える
          addNote(it, `winget の ${c.id}（${c.ver}）は、インストールスコープ（machine＝PC 全体／user＝このユーザーだけ）が今の物と違うなどの理由で、上から入れられませんでした。今の物をアンインストールしてから入れ直せます。`);
          fixes.push(book.add('wgs:' + c.id, 'winget_swap', `アンインストールして winget 版を入れる（${c.ver}）`,
            `今入っている物を winget でアンインストールしてから、winget で ${c.id}（${c.ver}）を入れます。そのアプリの設定やデータが消えることがあります。`, false,
            { argvs: [['winget', 'uninstall', '--id', c.id, '--exact', '--silent', '--accept-source-agreements'], installArgv(c.id)], ref: 'wgs:' + c.id }));
        } else if (c && WINGET_ID.test(c.id) && !(it.value && cmpVer(c.ver, it.value) < 0)) {
          addNote(it, `winget に同じアプリがあります（${c.id}、バージョン ${c.ver}）。入れ直すと、これからは winget で更新できます。`);
          fixes.push(book.add('wgi:' + c.id, 'winget_install', `winget で入れ直す（${c.ver}）`,
            `winget で ${c.id}（${c.ver}）を上から入れます。今のバージョンを残したまま上書きするので、設定はふつう残ります。入れ方が違うと失敗するので、そのときは今の物をアンインストールしてから入れてください。`, false,
            { argvs: [installArgv(c.id)], match_id: c.id, avail: c.ver, app: name, title: `${name}（winget で入れ直し）`, ref: c.ref !== undefined ? c.ref : 'wgi:' + c.id }));
        }
      }
      if (f) {
        addNote(it, `新しいバージョン ${r.avail} があります。`);
        fixes.push(f);
        const rei = book.reinstall(r); if (rei) fixes.push(rei);
        matchedIds.add(r.id);
      }
      if (!r && !registered(name, it.value)) uninstFixes(it, name, fixes);
    } else if (iid === 'dev-all') {
      // ドライバの更新は個々の行ではなく周辺機器の見出しに1つ（押しても解決しないため）
      fixes.push(book.settings('optional', rules.settings.optional_updates, 'オプションの更新を開く', '設定の Windows Update のオプションの更新（ドライバ）を開きます。'));
    } else if (iid.startsWith('dev-') && iid !== 'dev-all') {
      if (needs) reason = '自動では直せません（接続やドライバの確認が必要）。';
    } else if (iid.startsWith('jvn-dev-') || iid.startsWith('jvn-lan-')) {
      if (needs) reason = 'winget の対象ではないので、機器のメーカーのサイトで確認してください。';
    }
    if (lm && (iid.startsWith('sw-') || iid.startsWith('jvn-sw-'))) {
      const wr = lm.rowFor(name, it.value) || mt.rowFor(name, it.value);
      const pin = !!wr && (listRows || []).filter((r) => r.id === wr.id).length > 1;
      const ks = regKeys(it, name);
      const u = book.uninstall(wr, name, pin, ks);
      if (u) {
        if (!(ks.length && ks.every((g) => g.cmd && g.gone))) fixes.push(u); // アンインストーラーが無ければ winget でも消せない
        uninstFixes(it, name, fixes, false); // winget が失敗した・アンインストーラーが無い → 一覧から消す
      }
    }
    if (fixes.length) {
      it.fixes = fixes;
      if ((it.howto || '').includes('提供元') && fixes.some((f) => ['winget_upgrade', 'winget_install'].includes(f.kind))) it.howto = '「更新する」で最新版にできます。';
    } else if (needs && reason) addNote(it, reason);
    // winget に登録あり（最新の物も含む）。集約行は children のどれかが登録ありなら登録あり扱い
    if (lm && (iid.startsWith('sw-') || iid.startsWith('jvn-sw-') || iid.startsWith('soft-'))) {
      let reg;
      if (iid.startsWith('soft-')) reg = (it.children || []).some((c) => !c.header && registered(c.name, c.value));
      else reg = registered(name, it.value);
      if (reg) {
        it.winget = true;
        nReg += 1;
        const real = (fx) => (fx || []).filter((f) => f.kind !== 'winget_uninstall');
        if (!real(it.fixes).length && !(it.children || []).some((c) => real(c.fixes).length)) {
          if ((it.howto || '').startsWith('winget では更新できません')) it.howto = 'winget上では既に最新ですが、提供元サイトで最新版が手にはいるかご確認ください。';
          else if (!(needs && reason)) addNote(it, 'winget では最新。');
        }
      }
    }
    // 集約行（.NET 8 など）の中の個々のアプリ: 更新があれば個別の「更新する」
    if (iid.startsWith('soft-')) {
      for (const c of it.children || []) {
        if (c.header) continue;
        const r = mt.rowFor(c.name, c.value);
        if (r) {
          const f = book.upgrade(r, true, true);
          if (f) {
            c.fixes = [f];
            const rei = book.reinstall(r); if (rei) c.fixes.push(rei);
            matchedIds.add(r.id);
            if (c.status === null || c.status === undefined || c.status === 'unknown') {
              c.status = 'warn';
              c.note = [c.note, `新しいバージョン ${r.avail} があります。`].filter((x) => truthy(x)).join(' ／ ');
            }
          }
        }
        if (!truthy(c.fixes) && (c.status === null || c.status === undefined || c.status === 'unknown') && registered(c.name, c.value)) c.status = 'ok';
      }
    }
  }
  stats.wingetRegistered = nReg;
  stats.wingetMatched = matchedIds.size;
  stats.wingetUnmatched = (rows || []).filter((r) => !matchedIds.has(r.id)).map((r) => r.id);
  return [book.actions, stats];
}
