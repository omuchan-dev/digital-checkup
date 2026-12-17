// software-slice.mjs: ソフト系の判定（web/judge の software / jvn / ghost / book / winget / wgsearch）だけを、build.js なしで通して
// golden と比べられる形（{items, actions}）にする。build.js が出来たあとは build() の結果を直接 diff-items に渡せばよい。
//   node tests/tools/software-slice.mjs out.json
//   node tests/tools/diff-items.mjs out.json --only-re "^(sw-|jvn-sw-|soft-|ghost-|comp)" --only-act "^(wgu|uns|unreg|upg|rei|wgi|ins|msix|tool:vsinstaller|wsl|gh|ghost)"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toFacts, FIXTURES } from './to-facts.mjs';
import { readSoftware, dropGhosts, softwareItems, softwareListItems, regroupSoftware, nestComponents } from '../../web/judge/software.js';
import { scanGhosts, ghostRows } from '../../web/judge/ghost.js';
import { getMatcher } from '../../web/judge/jvn.js';
import { annotate, publicActions } from '../../web/judge/book.js';
import { scrub } from '../../web/judge/common.js';

/** 凍結した uninstall_full の値には InstallDate が無いので、旧 report.json のアプリ一覧から (名前, バージョン) で補う（テスト用の穴埋め） */
export function withInstallDates(facts, reportItems) {
  const m = new Map(reportItems.map((s) => [s.name + '\u0000' + s.version, s.installDate]));
  for (const e of facts.uninstall.entries) {
    const v = e.values;
    if (v.DisplayName && v.InstallDate === undefined) v.InstallDate = m.get(String(v.DisplayName) + '\u0000' + String(v.DisplayVersion ?? '')) || '';
  }
  return facts;
}

const RANK = { bad: 0, warn: 1, unknown: 2, ok: 3, ghost: 4 };
const rank = (it) => (RANK[it.status] ?? 2);
const hasWinget = (it) => !!it.winget || [...(it.fixes || []), ...(it.children || []).flatMap((c) => c.fixes || [])].some((f) => ['winget_upgrade', 'winget_install'].includes(f.kind));
const lower = (s) => String(s).toLowerCase();

/** ソフト系の行だけ。戻り {items, actions, stats, soft, ghosts} */
export function runSoftware({ facts, ctx }, { dropDates = false } = {}) {
  const [matcher, jvnOk] = getMatcher(ctx);
  const env = { ctx, today: ctx.today, matcher, jvnOk, jvnN: { software: 0, devices: 0, lan: 0 } };
  const ghosts = scanGhosts(facts, ctx);
  const gr = ghostRows(ghosts);
  const soft = dropGhosts(readSoftware(facts), ghosts);
  const [sw, consumed] = softwareItems(soft, ctx.rules.software, env);
  let items = [...sw, ...softwareListItems(soft, consumed, env)];
  const rep = { ...facts, software: { items: soft } };
  const [acts, fst] = annotate(items, rep, ctx.rules.fixes, null, ctx);
  items = nestComponents(items, facts, ctx);
  items = items.concat(gr.rows);
  const grp = regroupSoftware(items);
  // organize の、この系の行にかかわる部分だけ（cat を付けて、wg / other / ghost の並びにする）
  const cats = { wg: [], other: [], ghost: [] };
  for (const it of items) {
    const c = it.ghost ? 'ghost' : (['upd', 'latest'].includes(it.grp) || (it.grp === 'bad' && hasWinget(it)) ? 'wg' : 'other');
    it.cat = c; cats[c].push(it);
  }
  const by = (a, b) => rank(a) - rank(b) || (lower(a.name) < lower(b.name) ? -1 : lower(a.name) > lower(b.name) ? 1 : 0);
  cats.wg.sort(by); cats.other.sort(by); cats.ghost.sort((a, b) => (lower(a.name) < lower(b.name) ? -1 : lower(a.name) > lower(b.name) ? 1 : 0));
  const out = scrub([...cats.wg, ...cats.other, ...cats.ghost]);
  return { items: out, actions: { ...publicActions({ ...acts, ...gr.acts }) }, stats: { grp, fst, jvnN: env.jvnN }, soft, ghosts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  const { facts, ctx } = toFacts();
  withInstallDates(facts, JSON.parse(fs.readFileSync(path.join(FIXTURES, 'report.json'), 'utf8')).software.items);
  const r = runSoftware({ facts, ctx });
  if (out) fs.writeFileSync(out, JSON.stringify({ items: r.items, actions: r.actions }));
  console.log('items', r.items.length, JSON.stringify(r.stats));
}
