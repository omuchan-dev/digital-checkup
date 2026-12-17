// winget.js: 旧 Python 版 の winget 表の読み取り（parse_winget / parse_winget_list / head_cols）と名前・バージョンの正規化（nk / vkey）、
// Matcher（アプリ一覧 → winget の行）。Python 互換の小道具（pyStrip・pySplitlines・pyRe）もここに置く（software/book/ghost が使う）。
// DOM・fetch・Node API は使わない。入力は書き換えない。
import { casefold, cmpStr } from './common.js';

// ---- Python 互換の小道具 ----
const PYWS = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'; // str.isspace() の文字
const WS_RE = new RegExp('^[' + PYWS + ']+|[' + PYWS + ']+$', 'gu');
const WSL_RE = new RegExp('^[' + PYWS + ']+', 'u');
const WSR_RE = new RegExp('[' + PYWS + ']+$', 'u');
export const pyStrip = (s) => String(s).replace(WS_RE, '');
export const pyLstrip = (s) => String(s).replace(WSL_RE, '');
export const pyRstrip = (s) => String(s).replace(WSR_RE, '');
export const pySplitlines = (s) => { const a = String(s).split(/\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/u); if (a.length && a[a.length - 1] === '') a.pop(); return a; };
/** Python の str(x or "") */
export const pyStr = (x) => (x === null || x === undefined || x === 0 || x === false || x === '' ? '' : String(x));
/** Python の dict.get(k) が None / 空（falsy）か */
export const truthy = (x) => !(x === null || x === undefined || x === 0 || x === false || x === '' || (Array.isArray(x) && !x.length));

const WORD = '\\p{L}\\p{N}_';
const BND = '(?:(?<=[' + WORD + '])(?![' + WORD + '])|(?<![' + WORD + '])(?=[' + WORD + ']))'; // \b
const NBND = '(?:(?<=[' + WORD + '])(?=[' + WORD + '])|(?<![' + WORD + '])(?![' + WORD + ']))'; // \B
/** Python の re パターン文字列を、Unicode の \d \s \w \b に合わせた JS の正規表現にする（u フラグつき） */
export function pyRe(src, flags = '') {
  let out = '', cls = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const n = src[++i];
      if (n === 'd') out += '\\p{Nd}';
      else if (n === 'D') out += '\\P{Nd}';
      else if (n === 's') out += cls ? PYWS : '[' + PYWS + ']';
      else if (n === 'S') out += cls ? '' : '[^' + PYWS + ']';
      else if (n === 'w') out += cls ? WORD : '[' + WORD + ']';
      else if (n === 'W') out += cls ? '' : '[^' + WORD + ']';
      else if (n === 'b' && !cls) out += BND;
      else if (n === 'B' && !cls) out += NBND;
      else if (n === undefined) out += '\\\\';
      else if (/[A-Za-z0-9]/.test(n) || '^$\\.*+?()[]{}|/'.includes(n) || (cls && n === '-')) out += '\\' + n;
      else out += n; // u モードで不正な余計なエスケープ（\-, \" など）はそのまま
    } else if (c === '[' && !cls) {
      cls = true; out += c;
      if (src[i + 1] === '^') { out += '^'; i++; }
      if (src[i + 1] === ']') { out += '\\]'; i++; }
    } else if (c === ']' && cls) { cls = false; out += c; }
    else if (c === '(' && src.startsWith('(?P<', i)) { out += '(?<'; i += 3; }
    else out += c;
  }
  return new RegExp(out, flags.includes('u') ? flags : flags + 'u');
}

// ---- 表示幅（unicodedata.east_asian_width が W / F の文字。Unicode 17 の表） ----
const EA_SRC = '1100-115f,231a-231b,2329-232a,23e9-23ec,23f0,23f3,25fd-25fe,2614-2615,2630-2637,2648-2653,267f,268a-268f,2693,26a1,26aa-26ab,26bd-26be,26c4-26c5,26ce,26d4,26ea,26f2-26f3,26f5,26fa,26fd,2705,270a-270b,2728,274c,274e,2753-2755,2757,2795-2797,27b0,27bf,2b1b-2b1c,2b50,2b55,2e80-2e99,2e9b-2ef3,2f00-2fd5,2ff0-303e,3041-3096,3099-30ff,3105-312f,3131-318e,3190-31e5,31ef-321e,3220-3247,3250-a48c,a490-a4c6,a960-a97c,ac00-d7a3,f900-faff,fe10-fe19,fe30-fe52,fe54-fe66,fe68-fe6b,ff01-ff60,ffe0-ffe6,16fe0-16fe4,16ff0-16ff6,17000-18cd5,18cff-18d1e,18d80-18df2,1aff0-1aff3,1aff5-1affb,1affd-1affe,1b000-1b122,1b132,1b150-1b152,1b155,1b164-1b167,1b170-1b2fb,1d300-1d356,1d360-1d376,1f004,1f0cf,1f18e,1f191-1f19a,1f200-1f202,1f210-1f23b,1f240-1f248,1f250-1f251,1f260-1f265,1f300-1f320,1f32d-1f335,1f337-1f37c,1f37e-1f393,1f3a0-1f3ca,1f3cf-1f3d3,1f3e0-1f3f0,1f3f4,1f3f8-1f43e,1f440,1f442-1f4fc,1f4ff-1f53d,1f54b-1f54e,1f550-1f567,1f57a,1f595-1f596,1f5a4,1f5fb-1f64f,1f680-1f6c5,1f6cc,1f6d0-1f6d2,1f6d5-1f6d8,1f6dc-1f6df,1f6eb-1f6ec,1f6f4-1f6fc,1f7e0-1f7eb,1f7f0,1f90c-1f93a,1f93c-1f945,1f947-1f9ff,1fa70-1fa7c,1fa80-1fa8a,1fa8e-1fac6,1fac8,1facd-1fadc,1fadf-1faea,1faef-1faf8,20000-2fffd,30000-3fffd';
const EA = EA_SRC.split(',').map((r) => { const [a, b] = r.split('-'); return [parseInt(a, 16), parseInt(b || a, 16)]; });
export function isWide(cp) {
  let lo = 0, hi = EA.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (cp < EA[m][0]) hi = m - 1; else if (cp > EA[m][1]) lo = m + 1; else return true;
  }
  return false;
}
export const dw = (ch) => (isWide(ch.codePointAt(0)) ? 2 : 1);

// ---- 名前・バージョンの正規化（旧 nk / vkey） ----
export function nk(s) {
  return casefold(pyStrip(String(s || '').normalize('NFKC').replace(new RegExp('[' + PYWS + ']+', 'gu'), ' ')));
}
/** バージョンの比較用の配列（旧 vkey のタプル）。キーにするときは vkeyStr */
export function vkey(v) {
  let t = pyStrip(casefold(pyStrip(String(v || '').normalize('NFKC'))));
  t = t.replace(/^[<>= ]+/u, '');
  t = pyStrip(t);
  const parts = t.split(/[^0-9a-z]+/u).filter((p) => p);
  while (parts.length > 1 && parts[parts.length - 1] === '0') parts.pop();
  return parts;
}
export const vkeyStr = (v) => vkey(v).join('\u0001');

// ---- winget の表（読むだけ） ----
export const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9._+\-]{1,100}$/u;
export const OK_SRC = ['winget', 'msstore'];
const ROW = pyRe('^(?<name>.+?)\\s+(?<id>\\S+)\\s+(?<ver>(?:[<>]\\s*)?\\S+)\\s+(?<avail>\\S+)\\s+(?<src>winget|msstore)\\s*$');

/** `winget upgrade --include-unknown` の生の表 → 行（桁位置ではなく空白区切りで読む旧 parse_winget） */
export function parseWinget(text) {
  const rows = [];
  for (let line of pySplitlines(String(text).replace(/\r/g, '\n'))) {
    line = pyRstrip(line);
    if (!line || [...line].every((c) => '-= '.includes(c))) continue;
    const m = ROW.exec(line);
    if (!m || !WINGET_ID.test(m.groups.id)) continue;
    rows.push({ name: pyStrip(m.groups.name), id: m.groups.id, ver: pyStrip(m.groups.ver), avail: m.groups.avail, src: m.groups.src });
  }
  return rows;
}

/** 表示幅（全角=2）の桁 a〜b の文字列 */
export function sliceCols(line, a, b) {
  const out = []; let col = 0;
  for (const ch of line) {
    const w = dw(ch);
    if (col >= a && (b === null || b === undefined || col < b)) out.push(ch);
    col += w;
  }
  return pyStrip(out.join(''));
}

/** 表の見出し行 → 各列の先頭の桁（見出しの語は空白を含まないので、空白1つでも区切り） */
export function headCols(head) {
  const cols = [0]; let col = 0, sp = 0;
  for (const ch of pyRstrip(head)) {
    if (ch === ' ') sp++;
    else { if (sp >= 1 && col > 0) cols.push(col); sp = 0; }
    col += dw(ch);
  }
  return cols;
}

/** `winget list` の生の表を桁位置で読む（Source が空の行は登録なし。登録ありの行だけ返す） */
export function parseWingetList(text) {
  const lines = pySplitlines(String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
  for (let n = 0; n < lines.length; n++) {
    const t = pyStrip(lines[n]);
    if (t && [...t].every((c) => c === '-') && n > 0) {
      const cols = headCols(lines[n - 1]);
      if (cols.length < 5) return [];
      const rows = [];
      for (const ln2 of lines.slice(n + 1)) {
        if (!pyStrip(ln2)) continue;
        const [name, id, ver, avail, src] = [0, 1, 2, 3, 4].map((i) => sliceCols(ln2, cols[i], i + 1 < cols.length ? cols[i + 1] : null));
        if (OK_SRC.includes(src) && name && id) rows.push({ name, id, ver: pyStrip(ver.replace(/^[<> ]+/u, '')), avail, src });
      }
      return rows;
    }
  }
  return [];
}

/** アプリ一覧の (名前, バージョン) → winget の行。名前もバージョンも文字列として一致したときだけ。曖昧なら付けない。 */
export class Matcher {
  constructor(rows) {
    this.rows = rows || [];
    this.exact = new Map();
    this.trunc = [];
    for (const r of this.rows) {
      const name = nk(r.name);
      if (name.endsWith('…')) this.trunc.push([pyRstrip(name.replace(/…+$/u, '')), vkeyStr(r.ver), r]);
      else { const k = name + '\u0000' + vkeyStr(r.ver); if (!this.exact.has(k)) this.exact.set(k, r); }
    }
    this.byId = new Map();
    for (const r of this.rows) this.byId.set(r.id, r);
  }

  rowFor(name, version) {
    const n = nk(name), v = vkeyStr(version && version !== '-' ? version : '');
    const r = this.exact.get(n + '\u0000' + v);
    if (r) return r;
    const hits = this.trunc.filter(([pre, vv]) => n.startsWith(pre) && vv === v).map((x) => x[2]);
    return hits.length === 1 ? hits[0] : null;
  }
}
export { cmpStr };
