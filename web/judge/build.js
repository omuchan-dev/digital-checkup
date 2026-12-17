// build.js: 旧 Python 版の build() の移植（入口）。Node でもブラウザでも同じ。DOM・fetch・Node API は使わない。
// 契約（他モジュールとの名前）は CONTRACT.md。
import { item, scrub, cmpStr, pairKey } from './common.js';
import { windowsItems } from './windows.js';
import { browserItems } from './browsers.js';
import { routerItem } from './router.js';
import { peripheralItems } from './peripherals.js';
import { lanItems } from './lan.js';
import { bluetoothItems, BT_GROUP } from './bluetooth.js';
import { deviceOut } from './device.js';
import { Book, annotate } from './book.js';
import { buildSecurity } from './security.js';
import { readSoftware, softwareItems, softwareListItems, regroupSoftware, nestComponents } from './software.js';
import { scanGhosts } from './ghost.js';
import { getMatcher } from './jvn.js';

const CAT_ORDER = ['os', 'sec', 'wg', 'other', 'ghost', 'dev', 'lan', 'bt'];
const RANK = { bad: 0, warn: 1, unknown: 2, ok: 3, ghost: 4 };
const LST_NOTE = /\s*開くと一覧が出ます。/g;

const rank = (it) => (it.status in RANK ? RANK[it.status] : 2);
const hasWinget = (it) => {
  const fx = [...(it.fixes || []), ...(it.children || []).flatMap((c) => c.fixes || [])];
  return !!it.winget || fx.some((f) => f.kind === 'winget_upgrade' || f.kind === 'winget_install');
};

function kidItem(parent, c, n) {
  const k = item(`${parent.id}-k${n}`, parent.group ?? '', c.name || '', c.value || '', c.status || 'unknown', c.note || '', null, '');
  k.kid = true;
  k.cat = parent.cat;
  for (const f of ['sec', 'bt']) if (parent[f]) k[f] = true;
  if (c.badge) k.badge = c.badge;
  if (c.fixes && c.fixes.length) k.fixes = c.fixes;
  if (k.status !== 'warn' && k.status !== 'bad') k.nocount = true;
  return k;
}

const stripNote = (s) => (s || '').replace(LST_NOTE, '').trim();

/** 大項目（cat）を付け、「開くと一覧が出る行」の children を1件1行に展開する。 catfix は呼び出し側から渡す。 */
function organize(items, catfix) {
  const desc = {};
  const cats = {};
  for (const k of CAT_ORDER) cats[k] = [];
  for (const it of items) {
    const g = it.group;
    let c;
    if (it.ghost) c = 'ghost';
    else if (it.sw) {
      const gr = it.grp;
      c = gr === 'upd' || gr === 'latest' || (gr === 'bad' && hasWinget(it)) ? 'wg' : 'other';
    } else if (g === 'OS' || g === 'ブラウザ') c = 'os';
    else if (g === 'ルーター' || g === '他の機器') c = 'lan';
    else if (g === '周辺機器') c = 'dev';
    else if (g === BT_GROUP) c = 'bt';
    else if (it.sec) c = 'sec';
    else c = 'os';
    it.cat = c;
    cats[c].push(it);
  }

  const expand = (c, parentIds, descKey) => {
    const rows = cats[c];
    const parents = rows.filter((r) => parentIds.has(r.id) && r.children && r.children.length);
    if (!parents.length) return;
    const stand = new Map();
    for (const r of rows) if (!parents.includes(r)) { if (!stand.has(r.name)) stand.set(r.name, []); stand.get(r.name).push(r); }
    for (const par of parents) {
      const kids = [];
      par.children.forEach((ch, n) => {
        if (ch.header) return;
        if ((ch.status === 'warn' || ch.status === 'bad') && stand.has(ch.name)) return; // 同じ物の別行がもうある
        kids.push(kidItem(par, ch, n));
      });
      if (descKey) {
        desc[descKey] = stripNote(par.note);
        if (par.fixes && par.fixes.length) catfix[descKey] = par.fixes;
      }
      const idx = rows.indexOf(par);
      rows.splice(idx, 1, ...kids);
    }
  };

  expand('dev', new Set(['dev-all']), 'dev');
  expand('lan', new Set(['lan']), 'lan');
  expand('bt', new Set(['bt-sum']), 'bt');

  // 周辺機器: 同じ名前の ⚠️ 行を1行にまとめる（件数は w で保つ）
  const merged = [];
  const seen = new Map();
  for (const r of cats.dev) {
    if (r.kid) { merged.push(r); continue; }
    const o = seen.get(r.name);
    if (o === undefined) { seen.set(r.name, r); merged.push(r); continue; }
    o.w = (o.w ?? 1) + (r.w ?? 1);
    o.note = (o.note + '\n' + r.note).trim();
    if (!o.howto) o.howto = r.howto || '';
    const have = new Set((o.fixes || []).map((f) => f.id));
    for (const f of r.fixes || []) if (!have.has(f.id)) { (o.fixes ||= []).push(f); }
    if (rank(r) < rank(o)) o.status = r.status;
  }
  cats.dev = merged;

  // セキュリティ: 一覧行（lst）を、見出し行 listhd ＋ 1件1行に。
  const sec = cats.sec;
  const out = [];
  const byId = new Map(sec.map((r) => [r.id, r]));
  const pair = [['sec-ports-risk', 'sec-ports-list'], ['sec-autostart-risk', 'sec-autostart'], ['sec-ext-risk', 'sec-ext'], ['sec-certs-user', 'sec-certs']];
  const dropped = new Set();
  for (const [rid, lid] of pair) {
    const a = byId.get(rid), l = byId.get(lid);
    if (a && l && (l.children || []).some((c) => c.status === 'warn' || c.status === 'bad')) dropped.add(rid);
  }
  for (const r of sec) {
    if (dropped.has(r.id)) continue;
    if (r.lst && r.children && r.children.length) {
      const hd = {};
      for (const k of Object.keys(r)) if (k !== 'children') hd[k] = r[k]; // 「開く」ボタンは見出しに残す
      hd.listhd = true;
      hd.nocount = true;
      let note = stripNote(r.note);
      const pk = pair.find(([k, v]) => v === r.id && dropped.has(k));
      const risk = pk ? byId.get(pk[0]) : undefined;
      const kids = [];
      r.children.forEach((c, n) => { if (!c.header) kids.push(kidItem(r, c, n)); });
      if (risk) {
        note += '\n' + (risk.note || '').trim();
        const isw = (k) => k.status === 'warn' || k.status === 'bad';
        const wk = kids.find((k) => isw(k) && k.name === '3389') || kids.find(isw);
        if (risk.fixes && risk.fixes.length) wk.fixes = risk.fixes;
        if (risk.howto) wk.howto = risk.howto;
      }
      hd.note = note;
      kids.sort((a, b) => rank(a) - rank(b));
      out.push({ unit: [hd, ...kids], grp: r.group, rank: Math.min(...(kids.map(rank).length ? kids.map(rank) : [2])) });
    } else out.push({ unit: [r], grp: r.group, rank: rank(r) });
  }
  const gorder = ['Windows の守り', '外部からの接続', '改ざんの確認', 'アカウント・Wi-Fi'];
  const rest = [...new Set(out.map((u) => u.grp))].filter((g) => !gorder.includes(g)).sort(cmpStr);
  const res = [];
  for (const g of [...gorder, ...rest]) {
    for (const u of out.filter((u) => u.grp === g).sort((a, b) => a.rank - b.rank)) res.push(...u.unit);
  }
  cats.sec = res;

  // 並べ替え（Bluetooth と セキュリティは上で決めた順）
  for (const c of ['os', 'dev', 'lan']) cats[c].sort((a, b) => rank(a) - rank(b));
  const nm = (r) => String(r.name ?? 'None').toLowerCase();
  for (const c of ['wg', 'other']) cats[c].sort((a, b) => rank(a) - rank(b) || cmpStr(nm(a), nm(b)));
  cats.ghost.sort((a, b) => cmpStr(nm(a), nm(b)));
  desc.other = '「コンポーネント」は、ほかのアプリと一緒に入った物で、「インストールされているアプリ」には出ません。元のアプリをアンインストールすると一緒に消えます。'
    + '元のアプリが分かる物はそのアプリの行の中にまとめ、ここには元のアプリが分からない物だけを出しています。';
  cats.bt.sort((a, b) => (a.status === 'warn' ? 0 : 1) - (b.status === 'warn' ? 0 : 1));
  const flat = [];
  for (const c of CAT_ORDER) flat.push(...cats[c]);
  return [flat, desc];
}

/** 消えたアプリの残り。[rep の software から残骸を除いた物, 行, actions, まとめ情報] */
function ghostPart(soft, facts, ctx, errors) {
  let gh = [];
  try { gh = scanGhosts(facts, ctx) || []; } catch (e) { errors.push('ghost: ' + e.message); }
  if (!gh.length) return [soft, [], {}, null];
  const gone = new Set(gh.map((g) => pairKey(g.name, g.version)));
  const soft2 = soft.filter((s) => !gone.has(pairKey(String(s.name || ''), String(s.version || ''))));
  const rows = [];
  const acts = {};
  gh.forEach((g, n) => {
    const nm = g.name.trim(), ver = g.version.trim();
    const fid = `gh:${n}`;
    const desc = `「${nm}」を「インストールされているアプリ」の一覧から消します。先にバックアップ（.reg）を作ります。ファイルや他の設定には触りません。`;
    acts[fid] = { kind: 'ghost_remove', label: '一覧から消す', desc, bulk: false, ref: g.handle };
    const it = item(`ghost-${n}`, 'アプリ', nm, ver || '-', 'ghost', '本体のファイルが見つかりません。アンインストールできない一覧の残りです。', null, '');
    it.ghost = true;
    it.fixes = [{ id: fid, kind: 'ghost_remove', label: '一覧から消す', desc, bulk: false }];
    rows.push(it);
  });
  acts['ghost:all'] = {
    kind: 'ghost_remove', label: '残りをまとめて消す', bulk: false, ref: gh.map((g) => g.handle),
    desc: `消えたアプリの残り ${gh.length}件を一覧から消します。先にバックアップ（.reg）を作ります。`,
  };
  const info = { id: 'ghost:all', label: '残りをまとめて消す', n: gh.length, names: gh.map((g) => g.name.trim()) };
  return [soft2, rows, acts, info];
}

export function build(facts, ctx) {
  const errors = [];
  const today = ctx.today;
  const catfix = {};
  const soft0 = readSoftware(facts);
  const [soft, ghostRows, ghostActs, ghostInfo] = ghostPart(soft0, facts, ctx, errors);
  const rep = { ...facts, software: { items: soft } };
  const swRules = ctx.rules.software;
  const rtRules = ctx.rules.routers;

  let matcher = null, jvnOk = false;
  try { [matcher, jvnOk] = getMatcher(ctx); } catch (e) { matcher = null; jvnOk = false; errors.push('jvn: ' + e.message); }
  const env = { ctx, today, matcher, jvnOk: !!jvnOk, jvnN: { software: 0, devices: 0, lan: 0 } };

  let items = [];
  items.push(...windowsItems(facts, ctx));
  items.push(...browserItems(facts, ctx));
  const [sw, consumed] = softwareItems(soft, swRules, env);
  items.push(...sw);
  const [rItem, routerSrc] = routerItem(facts, rtRules, ctx);
  items.push(rItem);
  items.push(...softwareListItems(soft, consumed, env));
  items.push(...peripheralItems(facts, env));
  const [lan, lanStats] = lanItems(facts, env);
  items.push(...lan);
  items.push(...bluetoothItems(facts));
  let secActs = {};
  try { // Windows のセキュリティ設定（読むだけ）。失敗しても診断結果は出す
    const book = new Book();
    items.push(...buildSecurity(facts.security, item, book, ctx));
    secActs = { ...book.actions };
  } catch (e) { errors.push('security: ' + e.message + '\n' + e.stack); }
  const totalSw = soft.length + ghostRows.length;
  let acts, fst;
  try { // ワンボタン修正。失敗しても診断結果は出す
    [acts, fst] = annotate(items, rep, ctx.rules.fixes, routerSrc, ctx);
  } catch (e) {
    acts = {};
    fst = { error: `${e.name}: ${String(e.message).slice(0, 100)}` };
    errors.push('annotate: ' + e.message + '\n' + e.stack);
  }
  items = nestComponents(items, facts, ctx);
  items.push(...ghostRows);
  const grpN = regroupSoftware(items);
  const [flat, catdesc] = organize(items, catfix);

  const actionsFull = { ...acts, ...ghostActs, ...secActs };
  const actions = {};
  for (const [id, a] of Object.entries(actionsFull)) actions[id] = { kind: a.kind, label: a.label, desc: a.desc, bulk: !!a.bulk, ref: a.ref !== undefined ? a.ref : id }; // ref = PS のハンドル（実行内容 argv/keys はページに出さない。book.js publicActions と同じ）

  const g = (k) => (fst && k in fst ? fst[k] : null);
  const data = {
    note: `旧版の判定結果と同じ形。入っているアプリ ${totalSw} 件を1アプリ1行で出す（期限の表に一致した ${consumed.size} 件は ${sw.length} 行に集約し、中に入れた）。JVN iPedia（直近2年）と名前が一致した物は脆弱性情報の件数を出す（バージョンは機械的に比べられる物だけ比べる）。`,
    generated: today,
    stats: {
      software: {
        total: totalSw, aggregatedRows: sw.length, aggregatedMembers: consumed.size, groups: grpN,
        winget: { wingetRegistered: g('wingetRegistered'), wingetListRows: g('wingetListRows'), wingetListOk: g('wingetListOk'), wingetOk: g('wingetOk') },
      },
      lan: lanStats,
      jvn: { ...env.jvnN, indexOk: !!jvnOk },
    },
    items: scrub(flat),
    catdesc: scrub(catdesc),
    catfix,
    device: scrub(deviceOut(facts)),
    ...(ghostInfo ? { ghost: scrub(ghostInfo) } : {}),
  };
  const out = scrub(data); // MAC・IP の形を最後にもう一度ふるいにかける（旧 Python 版の run と同じ）
  out.actions = actions;
  out.actionsSpec = actions;
  if (errors.length) out._errors = errors;
  return out;
}

