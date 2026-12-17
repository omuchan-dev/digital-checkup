// wgsearch.js: 旧 Python 版 の「❓不明のアプリを winget のカタログと突き合わせて置き換え候補を出す」部分。
// winget search の実行そのものは PS（読むだけ）。ここは 検索する名前の選び方（targets）・検索結果の表の読み取り・候補の判定・候補の引き当て。
import { casefold, pairKey } from './common.js';
import { pyStrip, pyRe, pySplitlines, headCols, sliceCols } from './winget.js';

export const SKIP = pyRe('^\\$\\{|^KB\\d|Update for|Security Update|Hotfix|Language Pack|言語パック|Redistributable|Runtime -|' +
  'Windows Software Development Kit|Driver|ドライバ|SDK Arm|Targeting Pack|Microsoft \\.NET', 'i');
const NOISE_WORDS = pyRe('\\((x64|x86|64-bit|32-bit|amd64|arm64|64 ?ビット|32 ?ビット|user|machine|remove only)\\)|' +
  '\\b(x64|x86|64-bit|32-bit|amd64|arm64)\\b', 'ig');

export function nk(s) {
  return casefold(String(s || '').normalize('NFKC')).replace(/[^0-9a-z぀-ヿ一-鿿]+/gu, '');
}

/** 検索に使う名前: バージョンの数字・(x64) などを落とす。 */
export function baseName(name) {
  let s = String(name || '').normalize('NFKC').replace(NOISE_WORDS, ' ');
  s = s.replace(pyRe('\\s+v?\\d+(\\.\\d+)+(?=\\s|$)', 'g'), ' '); // 「Audacity 3.7.9」→「Audacity」（後ろの語は残す）
  s = s.replace(pyRe('\\s+\\d{4}$'), ''); // 末尾の年
  s = pyStrip(s.replace(pyRe('\\s+', 'g'), ' '));
  s = s.replace(pyRe('[\\s\\-–:]+$'), '');
  return pyStrip(s.replace(pyRe('\\s+', 'g'), ' '));
}

/** winget search の生の表 → [{name, id, ver, match, src}]。
 *  表の形は2通り。ソース列あり（名前・ID・バージョン［・一致］・ソース。旧 Python が読んでいた形）と、
 *  `--source winget` の表（ソース列なし。名前・ID・バージョン［・一致］）。見出しの最後が「ソース／Source」かどうかで決め、列なしの行は src = 'winget'。 */
export function parseSearch(text) {
  const lines = pySplitlines(String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
  for (let n = 0; n < lines.length; n++) {
    const t = pyStrip(lines[n]);
    if (t && [...t].every((c) => c === '-') && n > 0) {
      const head = lines[n - 1];
      const cols = headCols(head);
      const hasSrc = /(ソース|Source)\s*$/.test(head);
      const rows = [];
      for (const ln2 of lines.slice(n + 1)) {
        if (!pyStrip(ln2)) continue;
        const parts = cols.map((c, i) => sliceCols(ln2, c, i + 1 < cols.length ? cols[i + 1] : null));
        if (hasSrc) {
          if (parts.length < 4) continue;
          const name = parts[0], wid = parts[1], ver = parts[2], src = parts[parts.length - 1];
          const match = parts.length >= 5 ? parts[3] : '';
          if (['winget', 'msstore'].includes(src) && wid) rows.push({ name, id: wid, ver, match, src });
        } else {
          if (parts.length < 3 || !parts[1]) continue;
          rows.push({ name: parts[0], id: parts[1], ver: parts[2], match: parts.length >= 4 ? parts[3] : '', src: 'winget' });
        }
      }
      return rows;
    }
  }
  return [];
}

function major(v) {
  const m = /^\s*v?(\d+)/u.exec(String(v === null || v === undefined ? '' : v)); // 旧 _major（\s は ASCII でも十分）
  return m ? parseInt(m[1], 10) : null;
}

export function pubTokens(pub) {
  let s = String(pub || '').normalize('NFKC');
  s = casefold(s);
  s = s.replace(pyRe('\\b(inc|llc|ltd|co|corp|corporation|gmbh|limited|company|株式会社|有限会社|software|technologies|the)\\b\\.?', 'g'), ' ');
  return s.split(/[^0-9a-z]+/u).filter((t) => t.length >= 3);
}

/** sw: {name, version, publisher}、rows: 検索結果の行。候補 {strength:'強'|'弱', name,id,ver,match,src} か null */
export function judge(sw, rows) {
  const want = nk(baseName(sw.name)), full = nk(sw.name);
  const toks = pubTokens(sw.publisher);
  let best = null;
  for (const r of rows) {
    const rn = nk(r.name.replace(/…+$/u, ''));
    const nameOk = rn === want || rn === full || ([...want].length >= 4 && (rn.startsWith(want) || want.startsWith(rn)) && Math.abs([...rn].length - [...want].length) <= 6);
    if (!nameOk) continue;
    const mi = major(sw.version), mc = major(r.ver);
    if (mi !== null && mc !== null && mc < mi) continue; // winget の方が古い大きなバージョン（Python 3 と Python 2 など）は別物
    const idl = casefold(r.id);
    const pubOk = toks.length ? toks.some((t) => idl.includes(t) || nk(r.name).includes(t)) : false;
    const score = (pubOk ? 2 : 1) + (r.src === 'winget' ? 0.5 : 0) + (rn === want ? 0.3 : 0);
    if (!best || score > best[0]) best = [score, r, pubOk];
  }
  if (!best) return null;
  return { strength: best[2] ? '強' : '弱', ...best[1] };
}

/** 検索する名前の一覧（❓不明の sw- 行から。更新プログラム・ドライバ等を除き、名前の重複をまとめる）。
 *  items: regroup 済みの行、soft: アプリ一覧（発行元を引く）。 */
export function targets(items, soft) {
  const pubs = new Map();
  for (const e of soft || []) { const k = pairKey(e.name, e.version); if (!pubs.has(k)) pubs.set(k, e.publisher); }
  const out = [], seen = new Set();
  for (const it of items) {
    if (it.grp !== 'unknown' || !String(it.id).startsWith('sw-')) continue;
    const name = it.name || '';
    if (SKIP.test(name)) continue;
    const q = baseName(name);
    if ([...nk(q)].length < 3 || seen.has(casefold(q))) continue;
    seen.add(casefold(q));
    out.push({ name, version: it.value, publisher: pubs.get(pairKey(name, it.value)) || '', query: q });
  }
  return out;
}

/** 検索結果の控え cache（{query:{rows}}）から候補を引く。返り値は旧 winget_candidates.json の results と同じ形。 */
export function findCandidates(tg, cache) {
  return tg.map((sw) => {
    const c = cache && cache[sw.query];
    return { ...sw, candidate: c ? judge(sw, c.rows) : null, searched: !!c };
  });
}

/** 旧 load_candidates: Map<pairKey(名前, バージョン), 候補>。ctx.wgsearch は {results:[…]} か results の配列。 */
export function loadCandidates(ctx) {
  const d = ctx && ctx.wgsearch;
  const res = Array.isArray(d) ? d : (d && d.results) || [];
  const m = new Map();
  for (const r of res) if (r.candidate) m.set(pairKey(r.name, r.version === undefined || r.version === null ? 'None' : r.version), r.candidate);
  return m;
}
