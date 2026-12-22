// software.js: 旧 Python 版 の「アプリ」まわり（software_items / software_list_items / regroup_software / nest_components）と、
// アプリ一覧の読み出し（旧 Python 版の check_software）。入力は書き換えない（items は呼び出し側のもの）。
import { item, judgeEol, jvnNote, JVN_HOW, swAge, normName, cmpStr, cmpTuple, pyLower, pairKey, HOWTO, RUNTIME_PRODS } from './common.js';
import { parents, allEntries } from './ghost.js';
import { pyRe, pyStrip, pyRstrip, truthy } from './winget.js';

const g = (o, k) => (o && o[k] !== undefined ? o[k] : null);
const s_ = (x) => (x === null || x === undefined ? '' : String(x));

/** facts.uninstall.entries → [{name, version, publisher, installDate}]（旧 report.software.items と同じ中身・順）。
 *  (名前, バージョン) の重複は最初の1つだけ（HKLM64 → HKLM32 → HKCU の順）、名前の lower() の昇順（安定）。 */
export function readSoftware(facts) {
  const seen = new Set(), items = [];
  for (const e of (facts.uninstall && facts.uninstall.entries) || []) {
    const v = e.values || {};
    if (v.DisplayName === undefined || v.DisplayName === null || v.DisplayName === '') continue;
    const d = { name: String(v.DisplayName), version: s_(v.DisplayVersion), publisher: s_(v.Publisher), installDate: s_(v.InstallDate) };
    const k = pairKey(d.name, d.version);
    if (!seen.has(k)) { seen.add(k); items.push(d); }
  }
  return items.map((x, i) => [x, i]).sort((a, b) => cmpStr(pyLower(a[0].name), pyLower(b[0].name)) || a[1] - b[1]).map((x) => x[0]);
}

/** 残骸（scanGhosts の結果）に当たる (名前, バージョン) を soft から除く（旧 ghost_part の前半） */
export function dropGhosts(soft, ghosts) {
  if (!ghosts || !ghosts.length) return soft;
  const gone = new Set(ghosts.map((x) => pairKey(x.name, x.version)));
  return soft.filter((s) => !gone.has(pairKey(s_(s.name), s_(s.version))));
}

function firstGroup(m) {
  for (let i = 1; i < m.length; i++) if (m[i]) return m[i];
  return null;
}

const DOT3 = pyRe('\\d+\\.\\d+\\.\\d+');
const DOT0 = /\.0$/u;
// Office 本体（買って入れる物）の表示名。部品（校正ツール・Interop など）は含めない。本体のサポートが切れたら、更新でなく切り替えの案内にする
const OFFICE_SUITE = /^Microsoft Office (LTSC )?(Home|Personal|Professional|Standard)\b/iu;
const OFFICE_HOW = 'サポートが終わった Office には更新が出ません。新しい Office か Microsoft 365 への切り替えを検討してください。文書を見る・少し直すだけなら、無料の Web 版 Office でも足ります。';

/** 期限の表（rules）に当たるアプリを (製品, cycle) ごとに1行にまとめる。戻り [items, consumed(Set<soft の要素>)] */
export function softwareItems(soft, rules, env) {
  const today = env.today || (env.ctx && env.ctx.today);
  const eolAll = (env.ctx && env.ctx.eol) || null;
  const rs = [];
  for (const r of (rules && rules.rules) || []) {
    try {
      rs.push([r, pyRe(r.name_regex, 'i'), r.exclude_regex ? pyRe(r.exclude_regex, 'i') : null, pyRe(r.cycle_regex, 'i')]);
    } catch (e) { continue; }
  }
  const groups = new Map(); // `${product}\0${cyc}` → {rule, versions, members}
  for (const s of soft) {
    const name = s.name || '', ver = s.version || '';
    for (const [r, nre, xre, cre] of rs) {
      if (!nre.test(name) || (xre && xre.test(name))) continue;
      const src = r.cycle_from === 'name' ? name : ver;
      const m = cre.exec(src);
      const cyc = m ? firstGroup(m) : null;
      if (!cyc) continue;
      const gk = r.product + '\u0000' + cyc;
      let gr = groups.get(gk);
      if (!gr) groups.set(gk, gr = { product: r.product, cyc, rule: r, versions: [], members: [] });
      gr.members.push(s);
      const mv = r.cycle_from === 'name' ? DOT3.exec(name) : null;
      const shown = mv ? mv[0] : ver;
      if (shown && !gr.versions.includes(shown)) gr.versions.push(shown);
      break;
    }
  }
  const items = [], consumed = new Set();
  const sorted = [...groups.values()].sort((a, b) => cmpTuple([a.product, a.cyc], [b.product, b.cyc]));
  for (const gr of sorted) {
    const { product: prod, cyc, rule: r } = gr;
    const data = eolAll && Object.prototype.hasOwnProperty.call(eolAll, prod) && eolAll[prod] ? eolAll[prod] : null;
    const kids = gr.members.map((x, i) => [x, i]).sort((a, b) => cmpStr(pyLower(a[0].name || ''), pyLower(b[0].name || '')) || a[1] - b[1])
      .map(([m]) => ({ name: m.name || '', value: m.version || '-', status: 'unknown', note: m.installDate ? 'インストール日 ' + swAge(m.installDate) : '' }));
    const label = `${r.label} ${cyc}`;
    const shownV = gr.versions.slice(0, 3).join(', ') || cyc;
    if (data === null) {
      for (const m of gr.members) consumed.add(m);
      const it = item(`soft-${prod}-${cyc}`, 'アプリ', label, shownV, 'unknown', '期限の情報を取得できませんでした。', null, HOWTO.unknown);
      it.children = kids; it.sw = true;
      items.push(it);
      continue;
    }
    let row = null;
    for (const c of data) {
      if ([cyc, cyc.replace(DOT0, '')].includes(pyStrCycle(c.cycle))) { row = c; break; }
    }
    if (row === null) continue; // endoflife.date の cycle に一致しないものは行にしない
    for (const m of gr.members) consumed.add(m);
    const [st, note, eol] = judgeEol(row.eol, today);
    const it = item(`soft-${prod}-${cyc}`, 'アプリ', label, shownV, st, note, eol, RUNTIME_PRODS.has(prod) ? '' : HOWTO[st]);
    if (prod === 'office' && st === 'bad' && gr.members.some((m) => OFFICE_SUITE.test(m.name || ''))) it.howto = OFFICE_HOW;
    it.children = kids; it.sw = true;
    items.push(it);
  }
  return [items, consumed];
}

function pyStrCycle(c) { // str(c.get("cycle"))
  if (c === null || c === undefined) return 'None';
  if (c === true) return 'True';
  if (c === false) return 'False';
  return String(c);
}

/** 集約行に入らなかったアプリを1アプリ1行で返す。JVN に一致すれば bad/warn、無ければ unknown（あとで regroupSoftware が分ける） */
export function softwareListItems(soft, consumed, env) {
  const m = env.matcher;
  const out = [];
  soft.forEach((s, n) => {
    if (consumed && consumed.has(s)) return;
    const name = s.name || '', ver = s.version || '', pub = pyStrip(s.publisher || '');
    const r = m ? m.match(name, pub, ver) : null;
    const date = s.installDate ? 'インストール日 ' + swAge(s.installDate) : '';
    let it;
    if (r) {
      const st = r.status === 'bad' ? 'bad' : 'warn';
      if (env.jvnN) env.jvnN.software += 1;
      it = item('jvn-sw-' + [...normName(name)].slice(0, 40).join('') + '-' + [...normName(ver)].slice(0, 12).join('') + `-${n}`, 'アプリ', name, ver || '-', st,
        jvnNote(r, ver), null, JVN_HOW);
    } else {
      it = item(`sw-${n}`, 'アプリ', name, ver || '-', 'unknown', date, null, '');
    }
    it.sw = true;
    out.push(it);
  });
  return out;
}

/** アプリ行を winget の状態で4つに分ける（bad はそのまま／更新あり→warn／winget に登録あり→ok／それ以外 unknown）。it.grp を付ける。 */
export function regroupSoftware(items) {
  const n = { bad: 0, upd: 0, latest: 0, unknown: 0 };
  const upg = (x) => (x.fixes || []).some((f) => f.kind === 'winget_upgrade');
  for (const it of items) {
    if (!it.sw) continue;
    const kids = (it.children || []).filter((c) => !c.header);
    const hasUpd = upg(it) || kids.some(upg);
    let grp;
    if (it.status === 'bad') grp = 'bad';
    else if (hasUpd) {
      grp = 'upd'; it.status = 'warn';
      if (kids.length && !(it.note || '').includes('新しいバージョン')) it.note = pyRstrip(it.note || '') + ' 中のアプリに新しいバージョンがあります。';
    } else if (it.winget) { grp = 'latest'; it.status = 'ok'; }
    else { grp = 'unknown'; it.status = 'unknown'; }
    it.note = pyStrip(it.note || '');
    it.grp = grp;
    n[grp] += 1;
  }
  return n;
}

/** 一覧に出ないコンポーネントの行を、元のアプリ（分かる物だけ）の行の子にまとめる。直すボタンが付いた行は動かさない。 */
export function nestComponents(items, facts) {
  let par, ents;
  try { par = parents(facts); ents = allEntries(facts); } catch (e) { return items; }
  const shown = new Set(ents.filter((e) => !e.hidden).map((e) => pairKey(e.name, e.version)));
  const hidden = new Set(ents.filter((e) => e.hidden).map((e) => pairKey(e.name, e.version)).filter((k) => !shown.has(k)));
  for (const it of items) {
    const v = it.value || '';
    if (String(it.id || '').startsWith('sw-') && hidden.has(pairKey(it.name, v === '-' ? '' : v))) it.comp = true;
  }
  const byName = new Map();
  for (const it of items) {
    const id = String(it.id || '');
    if (id.startsWith('sw-') || id.startsWith('jvn-sw-') || id.startsWith('soft-')) {
      if (!byName.has(it.name)) byName.set(it.name, it);
      if (id.startsWith('soft-')) for (const c of it.children || []) if (!byName.has(c.name)) byName.set(c.name, it);
    }
  }
  const keep = [], moved = new Map();
  for (const it of items) {
    const iid = String(it.id || '');
    const v = it.value || '';
    const p = iid.startsWith('sw-') && !truthy(it.fixes) && ['unknown', 'ok'].includes(it.status) ? par.get(pairKey(it.name, v === '-' ? '' : v)) : null;
    const host = p ? byName.get(p) : undefined;
    if (host !== undefined && host !== it) {
      if (!moved.has(host)) moved.set(host, [host, []]);
      moved.get(host)[1].push(it);
    } else keep.push(it);
  }
  for (const [host, kids] of moved.values()) {
    const ch = [...(host.children || [])];
    const sorted = kids.map((x, i) => [x, i]).sort((a, b) => cmpStr(pyLower(s_(a[0].name)), pyLower(s_(b[0].name))) || a[1] - b[1]).map((x) => x[0]);
    for (const k of sorted) ch.push({ name: k.name || '', value: k.value || '-', status: 'unknown', note: '', part: true });
    host.children = ch;
    host.note = pyStrip(pyRstrip(host.note || '') + `\n一緒に入ったコンポーネントが ${kids.length} 件あります（開くと一覧が出ます）。このアプリをアンインストールすると一緒に消えます。`);
  }
  return keep;
}
