// judge-software.test.mjs: ソフト系の判定（web/judge の winget / jvn / wgsearch / ghost / software / book）の単体テスト。
//   node --test tests/judge-software.test.mjs
// 期待値の出どころ
//   - tests/fixtures-sample/software-cases.json   旧 Python 版が作った version_hit・Matcher.row_for・nk・vkey・head_cols・wgsearch の期待値（合成）
//   - tests/fixtures-sample/annotate-synth.json   旧 Python 版の annotate に合成データを通した期待値（更新あり・入れ直し・.NET 残り・後継・一覧から消す …）
//   - tests/fixtures/real/*                        実機から取った凍結データ（gitignore。無ければその部分は skip）：winget の生の表 121 行、ghost の期待値、golden.json
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { versionHit } from '../web/judge/jvn.js';
import { parseWinget, parseWingetList, headCols, sliceCols, nk, vkey, Matcher, pyRe, dw } from '../web/judge/winget.js';
import { baseName, pubTokens, judge as wgJudge, parseSearch, loadCandidates } from '../web/judge/wgsearch.js';
import { classify, scanGhosts, ghostRows, index as ghostIndex, parents, uninstallEntries } from '../web/judge/ghost.js';
import { softwareItems, regroupSoftware, nestComponents, dropGhosts } from '../web/judge/software.js';
import { Book, annotate, publicActions, SERVER_ONLY } from '../web/judge/book.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL = path.join(HERE, 'fixtures', 'real');
const hasReal = fs.existsSync(path.join(REAL, 'golden.json'));
const J = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const CASES = J(path.join(HERE, 'fixtures-sample', 'software-cases.json'));
const SYNTH = J(path.join(HERE, 'fixtures-sample', 'annotate-synth.json'));

test('version_hit: 旧 Python と同じ答え（320 通り）', () => {
  assert.equal(CASES.versionHit.length, 320);
  for (const [inst, vers, exp] of CASES.versionHit) assert.equal(versionHit(inst, vers), exp, JSON.stringify([inst, vers]));
});

test('version_hit: 代表例', () => {
  assert.equal(versionHit('1.26.31', ['1.26.31 およびそれ以前']), true);
  assert.equal(versionHit('1.26.32', ['1.26.31 およびそれ以前']), false);
  assert.equal(versionHit('26.06', ['26.01 未満']), false);
  assert.equal(versionHit('26.06', ['9.34 以上 26.01 未満']), null); // 範囲は機械的に比べない
  assert.equal(versionHit('', ['1.0 以前']), null);
  assert.equal(versionHit('1.0', []), null);
});

test('nk / vkey: Python の NFKC・casefold・末尾 0 の落とし方', () => {
  for (const [s, exp] of CASES.nk) assert.equal(nk(s), exp, s);
  for (const [s, exp] of CASES.vkey) assert.deepEqual(vkey(s), exp, JSON.stringify(s));
});

test('head_cols / 表示幅（全角=2）の桁切り', () => {
  for (const [h, exp] of CASES.headCols) assert.deepEqual(headCols(h), exp, h);
  for (const [l, a, b, exp] of CASES.slice) assert.equal(sliceCols(l, a, b), exp, l);
  assert.equal(dw('あ'), 2); assert.equal(dw('ａ'), 2); assert.equal(dw('a'), 1); assert.equal(dw('ｱ'), 1); // 半角カナは 1
});

test('Matcher.row_for: 名前もバージョンも文字列として一致したときだけ', () => {
  const m = new Matcher(CASES.rows);
  for (const [n, v, id] of CASES.rowFor) assert.equal((m.rowFor(n, v) || {}).id ?? null, id, JSON.stringify([n, v]));
  assert.equal(m.byId.get('Foo.Bar').id, 'Foo.Bar');
});

test('wgsearch: base_name / pub_tokens / judge / parse_search', () => {
  for (const [s, exp] of CASES.baseName) assert.equal(baseName(s), exp, s);
  for (const [s, exp] of CASES.pubTokens) assert.deepEqual(pubTokens(s), exp, String(s));
  for (const [sw, rows, exp] of CASES.judge) assert.deepEqual(wgJudge(sw, rows), exp, sw.name);
  for (const [text, exp] of CASES.parseSearch) assert.deepEqual(parseSearch(text), exp);
});

test('wgsearch.parseSearch: ソース列あり／なし（--source winget）の両方の表を読む', () => {
  const pad = (a, b, c, d) => `${a.padEnd(18)}${b.padEnd(20)}${c.padEnd(11)}${d}`;
  // --source winget の表（ソース列なし。一致列あり）
  const noSrc = ['名前' + ' '.repeat(16 - 2) + 'ID' + ' '.repeat(18) + 'バージョン' + ' '.repeat(11 - 10 + 5 - 5) + '一致', '-'.repeat(48), pad('Audacity', 'Audacity.Audacity', '3.7.1', 'Tag: audio'), pad('Foo', 'Foo.Bar', '1.0', '')].join('\n') + '\n';
  const r1 = parseSearch(noSrc);
  assert.deepEqual(r1.map((r) => [r.name, r.id, r.ver, r.src]), [['Audacity', 'Audacity.Audacity', '3.7.1', 'winget'], ['Foo', 'Foo.Bar', '1.0', 'winget']]);
  // 一致列も無い表
  const noSrcNoMatch = ['Name            Id            Version', '-'.repeat(40), 'Foo             Foo.Bar       1.0'].join('\r\n') + '\r\n';
  assert.deepEqual(parseSearch(noSrcNoMatch), [{ name: 'Foo', id: 'Foo.Bar', ver: '1.0', match: '', src: 'winget' }]);
  // ソース列あり
  const withSrc = ['Name            Id            Version Source', '-'.repeat(48), 'Foo             Foo.Bar       1.0     winget', 'Baz             Baz.Baz       2.0     msstore', 'Other           Oth.Er        3.0     something'].join('\n') + '\n';
  assert.deepEqual(parseSearch(withSrc).map((r) => [r.id, r.src]), [['Foo.Bar', 'winget'], ['Baz.Baz', 'msstore']]);
  // 表が無い（見つかりませんでした）
  assert.deepEqual(parseSearch('入力条件に一致するパッケージが見つかりません。\n'), []);
});

test('winget: 生の表の解析（合成）', () => {
  assert.deepEqual(parseWinget(SYNTH.rep.winget.upgradeRaw), SYNTH.expected.upgradeRows);
  assert.deepEqual(parseWingetList(SYNTH.rep.winget.listRaw), SYNTH.expected.listRows);
});

test('winget: 凍結した実物の生の表（upgrade 4 行・list 121 行）が旧パーサーの結果と一致', { skip: !hasReal }, () => {
  const up = fs.readFileSync(path.join(REAL, 'winget_upgrade.txt'), 'utf8'), li = fs.readFileSync(path.join(REAL, 'winget_list.txt'), 'utf8');
  assert.deepEqual(parseWinget(up), J(path.join(REAL, 'winget_upgrade.json')));
  const rows = parseWingetList(li);
  assert.equal(rows.length, 121);
  assert.deepEqual(rows, J(path.join(REAL, 'winget_list.json')));
});

test('ghost.classify: 迷う物は残骸にしない', () => {
  const v = (o) => ({ DisplayName: 'App', UninstallString: '"D:\\gone\\unins.exe"', ...o });
  const fs0 = { exe: 'D:\\gone\\unins.exe', exeExists: false, driveOk: true, loc: '', icon: '' };
  assert.equal(classify(v({}), fs0), 'uninstaller-missing');
  assert.equal(classify(v({}), { ...fs0, exeExists: true }), null); // 本体がある
  assert.equal(classify(v({}), { ...fs0, driveOk: false }), null); // ドライブが外れている
  assert.equal(classify(v({}), { ...fs0, exeExists: null }), null); // 調べられない = ある
  assert.equal(classify(v({}), { ...fs0, icon: 'D:\\gone\\app.res', iconExists: true }), null); // アイコンの元が残っている
  assert.equal(classify(v({}), { ...fs0, loc: 'D:\\gone', locExists: true }), null);
  assert.equal(classify(v({}), { ...fs0, loc: 'D:\\gone', locExists: false }), 'uninstaller-missing');
  assert.equal(classify(v({ SystemComponent: 1 }), fs0), null);
  assert.equal(classify(v({ WindowsInstaller: 1 }), fs0), null);
  assert.equal(classify(v({ ParentKeyName: 'x' }), fs0), null);
  assert.equal(classify(v({ ReleaseType: 'Update' }), fs0), null);
  assert.equal(classify(v({ UninstallString: 'MsiExec.exe /X{AAA}' }), fs0), null);
  assert.equal(classify(v({ UninstallString: 'rundll32 x,y' }), fs0), null);
  assert.equal(classify(v({ DisplayName: '  ' }), fs0), null);
  // 命令が無い: アイコンの先も無いときだけ
  const n0 = { DisplayName: 'App', DisplayIcon: 'D:\\gone\\app.res' };
  assert.equal(classify(n0, { icon: 'D:\\gone\\app.res', iconExists: false, iconDriveOk: true }), 'nothing-left');
  assert.equal(classify(n0, { icon: 'D:\\gone\\app.res', iconExists: false, iconDriveOk: false }), null);
  assert.equal(classify(n0, { icon: 'D:\\gone\\app.res', iconExists: false }), null); // ドライブが分からない
  assert.equal(classify(n0, { icon: '', iconExists: null }), null);
  assert.equal(classify({ ...n0, ModifyPath: 'x' }, { icon: 'D:\\gone\\app.res', iconExists: false, iconDriveOk: true }), null);
});

test('ghost.scanGhosts / ghostRows: 同じ名前・バージョンの生きた登録があれば残骸ではない。行と action を作る', () => {
  const mk = (sub, name, ver, o = {}, fsx = {}) => ({ handle: 'k' + sub, hive: 'HKLM', view: 64, sub, keyId: 'HKLM:64:' + sub,
    values: { DisplayName: name, DisplayVersion: ver, UninstallString: '"D:\\x\\u.exe"', ...o }, fs: { exe: 'D:\\x\\u.exe', exeExists: false, driveOk: true, loc: '', icon: '', ...fsx } });
  const facts = { uninstall: { entries: [mk('b', 'Beta', '1'), mk('a', 'alpha', '2'), mk('c', 'Same', '1'), mk('d', 'Same', '1', {}, { exeExists: true }), mk('e', 'Bad Sub!', '1', {}), mk('f', ' Zed ', '3')] } };
  facts.uninstall.entries[4].sub = 'bad/sub';
  const gh = scanGhosts(facts);
  assert.deepEqual(gh.map((g) => g.name), ['alpha', 'Beta', ' Zed ']); // name.strip().lower() の昇順
  assert.equal(gh[0].reason, 'uninstaller-missing');
  const { rows, acts, info } = ghostRows(gh);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].name, 'Zed');
  assert.deepEqual(rows[0].fixes[0], { id: 'gh:0', kind: 'ghost_remove', label: '一覧から消す', desc: rows[0].fixes[0].desc, bulk: false });
  assert.equal(info.n, 3);
  assert.deepEqual(Object.keys(acts), ['gh:0', 'gh:1', 'gh:2', 'ghost:all']);
  const pub = publicActions(acts);
  assert.equal(pub['gh:1'].ref, gh[1].handle);
  assert.deepEqual(pub['ghost:all'].ref, gh.map((g) => g.handle));
  assert.deepEqual(Object.keys(pub['gh:0']).sort(), ['bulk', 'desc', 'id', 'kind', 'label', 'ref']);
  assert.deepEqual(dropGhosts([{ name: 'Beta', version: '1' }, { name: 'Other', version: '' }], gh).map((s) => s.name), ['Other']);
});

test('Book.add / publicActions: 実行内容（argv・キー・URI）をページに出さない', () => {
  const b = new Book();
  const row = { name: 'App…', id: 'A.B', ver: '< 1.0', avail: '1.1', src: 'msstore', ref: 'wu0' };
  const f = b.upgrade(row, true);
  assert.deepEqual(f, { id: 'upg:A.B', kind: 'winget_upgrade', label: '更新する（1.0 → 1.1）', desc: 'winget で A.B を更新します（1.0 → 1.1）。', bulk: true });
  assert.deepEqual(b.actions['upg:A.B'].argvs[0], ['winget', 'upgrade', '--id', 'A.B', '--exact', '--source', 'msstore', '--silent', '--accept-source-agreements', '--accept-package-agreements']);
  b.add('upg:A.B', 'x', 'y', 'z', false); // 同じ id は最初のものを残す。bulk は OR
  assert.equal(b.actions['upg:A.B'].kind, 'winget_upgrade'); assert.equal(b.actions['upg:A.B'].bulk, true);
  b.settings('windowsupdate', 'ms-settings:windowsupdate', 'WU', 'd');
  b.tool('hosts', 'h', 'd');
  b.url('router-admin', 'http://192.168.1.1/', 'u', 'd');
  b.uninstall({ ...row, src: 'winget' }, 'App', true, [{ hive: 'HKLM', view: 64, sub: 'x', cmd: true, gone: false, handle: 'k1' }]);
  assert.equal(b.install(['bad id!'], 'l', 'd'), null);
  assert.equal(b.extPage('Chrome', 'Default', 'x'.repeat(32), 'chrome', 'p'), null); // 拡張 ID は a-p の 32 文字
  assert.ok(b.extPage('Chrome', 'Profile 1', 'a'.repeat(32), 'chrome', 'p'));
  const pub = publicActions(b.actions);
  for (const a of Object.values(pub)) {
    assert.deepEqual(Object.keys(a).sort(), ['bulk', 'desc', 'id', 'kind', 'label', 'ref']);
    for (const k of SERVER_ONLY) assert.ok(!(k in a), k);
  }
  const text = JSON.stringify(pub);
  for (const secret of ['ms-settings', '192.168', '--silent', 'argvs', 'HKLM']) assert.ok(!text.includes(secret), secret);
  assert.equal(pub['set:windowsupdate'].ref, 'set:windowsupdate');
  assert.equal(pub['upg:A.B'].ref, 'wu0');
});

// ---- annotate（旧 Python 版の annotate との突き合わせ。合成データ） ----
test('annotate: 合成データで旧 Python 版の annotate と同じ items / actions / 統計', () => {
  const items = structuredClone(SYNTH.items);
  const rep = structuredClone(SYNTH.rep);
  const [acts, st] = annotate(items, rep, SYNTH.rules, null, structuredClone(SYNTH.ctx));
  const exp = SYNTH.expected;
  assert.equal(items.length, exp.items.length);
  for (let i = 0; i < items.length; i++) assert.deepEqual(items[i], exp.items[i], items[i].id); // fixes は id も含めて一致
  // actions: 同じ id・同じ並び・同じ中身（実行内容も。ref は新設なので除く。keys は handle / keyId を除く）
  assert.deepEqual(Object.keys(acts), Object.keys(exp.actions));
  const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'ref' || k === 'handle' || k === 'keyId' ? undefined : v)));
  for (const id of Object.keys(exp.actions)) assert.deepEqual(strip(acts[id]), exp.actions[id], id);
  assert.deepEqual(st, exp.stats);
});

test('annotate: ページに渡す actions に実行内容が無い', () => {
  const items = structuredClone(SYNTH.items), rep = structuredClone(SYNTH.rep);
  const [acts] = annotate(items, rep, SYNTH.rules, null, structuredClone(SYNTH.ctx));
  const pub = publicActions(acts);
  const text = JSON.stringify(pub);
  for (const secret of ['argvs', 'System32', 'HKLM', 'Uninstall.exe', 'unins000', 'IGNOREDEPENDENCIES', 'ms-settings:', 'http://192']) assert.ok(!text.includes(secret), secret);
  const kinds = new Set(Object.values(pub).map((a) => a.kind));
  for (const k of ['winget_upgrade', 'winget_reinstall', 'winget_install', 'winget_uninstall', 'launch_uninstall', 'reg_remove', 'msi_uninstall', 'open_tool', 'wsl_update', 'open_url', 'open_settings']) assert.ok(kinds.has(k), k);
});

test('nest_components / regroup_software: 小さな例', () => {
  const facts = { uninstall: { entries: [
    { handle: 'k1', hive: 'HKLM', view: 64, sub: 'Parent', values: { DisplayName: 'Parent App', DisplayVersion: '1', Publisher: 'P' }, bpk: '', pdn: '' },
    { handle: 'k2', hive: 'HKLM', view: 64, sub: 'Part', values: { DisplayName: 'Part Of Parent', DisplayVersion: '1', Publisher: 'P', SystemComponent: 1 }, bpk: '', pdn: 'Parent App' },
  ], dependencies: { deps: {}, prov: {} } } };
  const items = [
    { id: 'sw-0', name: 'Parent App', value: '1', status: 'unknown', note: '', sw: true },
    { id: 'sw-1', name: 'Part Of Parent', value: '1', status: 'unknown', note: 'x', sw: true },
    { id: 'sw-2', name: 'Lonely', value: '-', status: 'unknown', note: '', sw: true },
  ];
  const out = nestComponents(items, facts);
  assert.deepEqual(out.map((i) => i.id), ['sw-0', 'sw-2']);
  assert.equal(out[0].children[0].part, true);
  assert.ok(out[0].note.includes('一緒に入ったコンポーネントが 1 件'));
  assert.deepEqual(regroupSoftware(out), { bad: 0, upd: 0, latest: 0, unknown: 2 });
  out[0].fixes = [{ kind: 'winget_upgrade' }];
  assert.equal(regroupSoftware(out).upd, 1); assert.equal(out[0].status, 'warn'); assert.equal(out[0].grp, 'upd');
});

test('software_items: 期限の表（合成の eol）', () => {
  const rules = { rules: [{ label: 'Python', name_regex: '^Python \\d', exclude_regex: 'Launcher', product: 'python', cycle_from: 'name', cycle_regex: '^Python (\\d+\\.\\d+)' }] };
  const soft = [{ name: 'Python 3.9.1 (64-bit)', version: '3.9.1150.0', publisher: 'PSF', installDate: '20260102' }, { name: 'Python Launcher', version: '3.9', publisher: '', installDate: '' }];
  const env = { today: '2026-12-17', ctx: { eol: { python: [{ cycle: '3.9', eol: '2025-10-31' }] } } };
  const [items, consumed] = softwareItems(soft, rules, env);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'soft-python-3.9'); assert.equal(items[0].status, 'bad'); assert.equal(items[0].value, '3.9.1');
  assert.equal(items[0].note, 'サポートが終了しています（2025-10-31、412日前）。');
  assert.equal(items[0].howto, ''); // ランタイムは「入れ替えを」を出さない
  assert.equal(items[0].children[0].note, 'インストール日 2026-01-02');
  assert.equal(consumed.size, 1);
  const [it2] = softwareItems(soft, rules, { today: '2026-12-17', ctx: { eol: {} } });
  assert.equal(it2[0].status, 'unknown'); assert.equal(it2[0].note, '期限の情報を取得できませんでした。');
});

test('pyRe: Python の \\b \\d \\s を Unicode で', () => {
  assert.ok(pyRe('\\bSDK \\d').test('x SDK ９'));
  assert.ok(!pyRe('\\bSDK').test('xSDK'));
  assert.ok(pyRe('a\\sb').test('a\u3000b'));
});

// ---- 凍結した実データ（golden）との突き合わせ ----
test('ghost: index / parents / 登録一覧が旧 Python の凍結結果と一致', { skip: !hasReal }, async () => {
  const { toFacts } = await import('./tools/to-facts.mjs');
  const { facts } = toFacts(undefined, { jvn: false });
  const exp = J(path.join(REAL, 'ghost_expected.json'));
  assert.equal(scanGhosts(facts).length, exp.scan.length);
  const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
  const idx = [...ghostIndex(facts)].map(([k, v]) => { const [n, ver] = k.split('\0'); return JSON.stringify(sortKeys([n, ver, v.map((g) => ({ cmd: g.cmd, gone: g.gone, hive: g.hive, name: g.name, sub: g.sub, version: g.version, view: g.view }))])); }).sort();
  assert.deepEqual(idx, exp.index.map((x) => JSON.stringify(sortKeys(x))).sort());
  const par = [...parents(facts)].map(([k, v]) => { const [n, ver] = k.split('\0'); return JSON.stringify([n, ver, v]); }).sort();
  assert.deepEqual(par, exp.parents.map((x) => JSON.stringify(x)).sort());
  const un = J(path.join(REAL, 'uninstall_full.json')).hcFixEntries;
  assert.deepEqual(uninstallEntries(facts).map(({ name, guid, hidden, msi }) => ({ name, guid, hidden, msi })), un);
});

test('golden: ソフト系の行・fixes・notes・actions が旧 Python と 0 差分', { skip: !hasReal }, async () => {
  const { toFacts, FIXTURES } = await import('./tools/to-facts.mjs');
  const { runSoftware, withInstallDates } = await import('./tools/software-slice.mjs');
  const { facts, ctx } = toFacts();
  withInstallDates(facts, J(path.join(FIXTURES, 'report.json')).software.items);
  const r = runSoftware({ facts, ctx });
  const out = path.join(os.tmpdir(), `judge-software-${process.pid}.json`);
  fs.writeFileSync(out, JSON.stringify({ items: r.items, actions: r.actions }));
  try {
    const p = spawnSync(process.execPath, [path.join(HERE, 'tools', 'diff-items.mjs'), out, '--only-re', '^(sw-|jvn-sw-|soft-|ghost-|comp)',
      '--only-act', '^(wgu|uns|unreg|upg|rei|wgi|ins|msix|tool:vsinstaller|wsl|gh|ghost)'], { encoding: 'utf8' });
    assert.equal(p.status, 0, p.stdout + p.stderr);
    assert.match(p.stdout, /不一致 0 件/);
    assert.ok(r.items.length >= 245);
  } finally { fs.rmSync(out, { force: true }); }
  assert.deepEqual(r.stats.grp, { bad: 1, upd: 0, latest: 62, unknown: 182 });
  assert.equal(r.stats.jvnN.software, 24);
});

test('wgsearch: 実データの検索結果の控えから、旧 Python の候補と同じ物が出る', { skip: !hasReal }, async () => {
  const { toFacts } = await import('./tools/to-facts.mjs');
  const { findCandidates, targets } = await import('../web/judge/wgsearch.js');
  const { runSoftware, withInstallDates } = await import('./tools/software-slice.mjs');
  const { facts, ctx } = toFacts(undefined, { jvn: false });
  withInstallDates(facts, J(path.join(REAL, 'report.json')).software.items);
  const r = runSoftware({ facts, ctx });
  const tg = targets(r.items, r.soft);
  const exp = ctx.wgsearch.results;
  // 凍結した候補の控えは、凍結の少し前の検索結果（その後に増えた対象が数件ある）。控えにある名前は、順番も含めて全部 targets に出る
  const byQ = new Map(tg.map((t) => [t.query, t]));
  for (const e of exp) { const t = byQ.get(e.query); assert.ok(t, e.query); assert.deepEqual([t.name, t.version, t.publisher], [e.name, e.version, e.publisher]); }
  assert.deepEqual(tg.filter((t) => exp.some((e) => e.query === t.query)).map((t) => t.query), exp.map((e) => e.query));
  assert.ok(tg.length >= exp.length && tg.length - exp.length < 10);
  const res = findCandidates(tg, ctx.wgsearchCache).filter((x) => exp.some((e) => e.query === x.query));
  assert.deepEqual(res.map((x) => x.candidate), exp.map((x) => x.candidate));
  assert.equal(loadCandidates(ctx).size, exp.filter((x) => x.candidate).length);
});

test('annotate: winget が上書きを断った物（session.noInstall）には「winget で入れ直す」の代わりに、アンインストールして入れるボタンを出す', () => {
  const pick = (noInstall) => {
    const items = structuredClone(SYNTH.items);
    const rep = structuredClone(SYNTH.rep);
    if (noInstall) rep.session = { ...(rep.session || {}), noInstall };
    annotate(items, rep, SYNTH.rules, null, structuredClone(SYNTH.ctx));
    return items.find((i) => i.name === 'Candidate App 7.1');
  };
  const before = pick(null);
  assert.ok(before.fixes.some((f) => f.id.startsWith('wgi:')), '最初はボタンあり');
  const after = pick({ 'Cand.CandidateApp': '2026-12-18 01:00' });
  assert.ok(!(after.fixes || []).some((f) => f.id.startsWith('wgi:')), '断られた後は「winget で入れ直す」なし');
  const sw = (after.fixes || []).find((f) => f.id === 'wgs:Cand.CandidateApp');
  assert.ok(sw && sw.kind === 'winget_swap', '代わりに「アンインストールして winget 版を入れる」');
  assert.match(after.note, /インストールスコープ/);
});
