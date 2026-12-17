// sec-only.mjs: web/judge/security.js の buildSecurity だけを、旧 Python 版の build_items の出力（保守者専用の sec_py.py が必要。非同梱）と比べる。
// 使い方: node tests/tools/sec-only.mjs [--sec 変種.json]        （python を呼んで正解を作る。node は開発機だけ）
// book.js / common.js があればそれを使う。無ければ、同じ中身の最小の代用品を使う。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toFacts } from './to-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const J = path.resolve(HERE, '..', '..', 'web', 'judge');
const tmp = path.join(os.tmpdir(), `sec_py_${process.pid}.json`);
const secArg = process.argv.includes('--sec') ? process.argv[process.argv.indexOf('--sec') + 1] : null;
execFileSync('python', ['-I', path.join(HERE, 'sec_py.py'), '--out', tmp, ...(secArg ? ['--sec', secArg] : [])], { stdio: ['ignore', 'ignore', 'inherit'] });
const gold = JSON.parse(fs.readFileSync(tmp, 'utf8'));
fs.unlinkSync(tmp);

const imp = async (f) => (fs.existsSync(path.join(J, f)) ? import(pathToFileURL(path.join(J, f)).href) : null);
const { buildSecurity } = await import(pathToFileURL(path.join(J, 'security.js')).href);
const bookMod = await imp('book.js');
const item = (id, group, name, value, status, note, eol = null, howto = '') => ({ id, group, name, value, status, note, eol, howto, sample: false });
let Book = bookMod && bookMod.Book;
let usedFake = false;
if (!Book) {
  usedFake = true;
  Book = class {
    constructor() { this.actions = {}; }
    add(id, kind, label, desc, bulk = false, spec = {}) {
      const a = (this.actions[id] ??= { kind, label, desc, bulk: false, ...spec });
      a.bulk = a.bulk || bulk;
      return { id, kind, label, desc, bulk };
    }
    settings(key, uri, label, desc) { return this.add('set:' + key, 'open_settings', label, desc, false, { uri }); }
    tool(key, label, desc) { return this.add('tool:' + key, 'open_tool', label, desc, false, { tool: key }); }
    extPage(browser, profile, ext, store, pname) {
      if (!['Chrome', 'Edge'].includes(browser) || !['chrome', 'edge'].includes(store) || !/^[a-p]{32}$/.test(ext || '') || !/^(Default|Profile \d{1,3})$/.test(profile || '')) return null;
      return this.add(`ext:${browser}:${profile}:${ext}`, 'open_ext', `${pname} で開く`, `${browser} の「${pname}」で、この拡張機能のストアのページを開きます。「削除」を押すと消せます。`, false, { browser, profile, ext, store });
    }
    profileRemove(browser, profile, pname, current = false) {
      if (!['Chrome', 'Edge'].includes(browser) || !/^(Default|Profile \d{1,3})$/.test(profile || '')) return null;
      return this.add(`pdel:${browser}:${profile}`, 'profile_remove', 'このプロフィールを消す',
        `${browser} のプロフィール「${pname}」を消します。` + (current ? 'いま使っているプロフィールです。' : '') +
        'ブックマーク・保存したパスワード・履歴・拡張機能・ログイン状態がこの PC から消えます（Google などに同期していた分は、アカウント側に残ります）。' +
        `フォルダはごみ箱へ移すので、ごみ箱から戻せます。${browser} を全部閉じてから押してください。`, false, { browser, profile });
    }
    browserProfile(browser, profile, pname) {
      if (!['Chrome', 'Edge'].includes(browser) || !/^(Default|Profile \d{1,3})$/.test(profile || '')) return null;
      const scheme = browser === 'Edge' ? 'edge' : 'chrome';
      return this.add(`prof:${browser}:${profile}`, 'open_ext', `${pname} を開く`, `${browser} の「${pname}」を開きます。アドレス欄に ${scheme}://extensions と入れると拡張機能の画面が出ます。`, false, { browser, profile, ext: '', store: '' });
    }
  };
}

const { facts, ctx } = toFacts(undefined, { jvn: false });
const book = new Book();
if (secArg) facts.security = JSON.parse(fs.readFileSync(secArg, 'utf8'));
const rows = buildSecurity(facts.security, item, book, ctx);
const js = JSON.parse(JSON.stringify({ rows, actions: book.actions }));

const canon = (v) => JSON.stringify(sort(v));
function sort(v) {
  if (Array.isArray(v)) return v.map(sort);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sort(v[k]); return o; }
  return v;
}
let bad = 0;
const rep = (m) => { bad++; console.log(m); };
const gr = gold.rows, jr = js.rows;
if (gr.length !== jr.length) rep(`row count: py ${gr.length} js ${jr.length}`);
for (let i = 0; i < Math.max(gr.length, jr.length); i++) {
  const a = gr[i], b = jr[i];
  if (canon(a) !== canon(b)) {
    rep(`row ${i} ${a && a.id} / ${b && b.id}`);
    const ks = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of ks) if (canon(a?.[k]) !== canon(b?.[k])) console.log(`  ${k}:\n    py ${canon(a?.[k]).slice(0, 300)}\n    js ${canon(b?.[k]).slice(0, 300)}`);
  }
}
const ga = Object.keys(gold.actions), ja = Object.keys(js.actions);
if (canon(ga) !== canon(ja)) rep(`actions ids differ (order matters? sorted compare): py ${ga.length} js ${ja.length}`);
for (const k of new Set([...ga, ...ja])) if (canon(gold.actions[k]) !== canon(js.actions[k])) rep(`action ${k}\n  py ${canon(gold.actions[k])}\n  js ${canon(js.actions[k])}`);
if (JSON.stringify(ga) !== JSON.stringify(ja)) console.log('note: action insertion order differs');
console.log(`sec-only: ${gr.length} rows, ${ga.length} actions, ${bad} diffs` + (usedFake ? ' (book.js 無し: 代用 Book)' : ''));
process.exit(bad ? 1 : 0);
