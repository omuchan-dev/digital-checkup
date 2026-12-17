// common.js: 旧 Python 版の共通部品の移植。DOM・fetch・Node API は使わない。
// Python の挙動（str.lower / casefold / sorted / round / \b と \w の Unicode 解釈）に合わせてある。

// ---- Python の \w / \b（Unicode）を JS で ----
const W = '[\\p{L}\\p{N}_]';
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`; // \b

// ---- 行（item） ----
export function item(id, group, name, value, status, note, eol = null, howto = '') {
  return { id, group, name, value, status, note, eol: eol === undefined ? null : eol, howto, sample: false };
}

export const MAP = { ok: 'ok', warn: 'warn', ng: 'bad', bad: 'bad', unk: 'unknown' };

// アプリを動かすためのコンポーネント（使う人は開発者でないので「更新するか入れ替えを」は出さない）
export const RUNTIME_PRODS = new Set(['dotnet', 'nodejs', 'python', 'eclipse-temurin', 'microsoft-build-of-openjdk', 'oracle-jdk']);

export const HOWTO = {
  bad: '新しいバージョンへ更新するか、入れ替えを検討してください。',
  warn: '期限までに新しいバージョンへ更新してください。',
  ok: '',
  unknown: '提供元のサポートページで確認してください。',
};

// ---- 日付（ctx.today だけを使う） ----
export function isoDays(a, b) { // a - b（日数）。どちらも 'YYYY-MM-DD'（先頭10文字だけ見る）
  const t = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((t(a) - t(b)) / 86400000);
}
export function validIso(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) && !isNaN(Date.parse(s.slice(0, 10))); }
export function daysTo(eol, today) { return isoDays(eol, today); }

/** eol: 日付文字列 / false / true / null -> [status, note, eol文字列] */
export function judgeEol(eol, today) {
  if (eol === true) return ['bad', 'サポートが終了しています。', null];
  if (!eol) return ['ok', 'サポート終了日の予定はありません。', null];
  const d = daysTo(eol, today);
  if (d < 0) return ['bad', `サポートが終了しています（${eol}、${-d}日前）。`, eol];
  if (d <= 180) return ['warn', `サポート終了まであと${d}日（${eol}）。`, eol];
  return ['ok', `サポート終了まであと${d}日（${eol}）。`, eol];
}

// ---- Python 互換の並べ替え・丸め ----
export function cmpStr(a, b) { // Python の str 比較（コードポイント順。UTF-16 の順とは astral 文字で違う）
  a = String(a); b = String(b);
  if (a === b) return 0;
  const ia = a[Symbol.iterator](), ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next(), y = ib.next();
    if (x.done || y.done) return x.done && y.done ? 0 : x.done ? -1 : 1;
    const cx = x.value.codePointAt(0), cy = y.value.codePointAt(0);
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}
/** Python のタプル（または要素ごとの比較）。数値は数値、文字列は cmpStr、配列は再帰 */
export function cmpTuple(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) { const c = cmpTuple(a[i], b[i]); if (c) return c; }
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
  }
  if (typeof a === 'string' || typeof b === 'string') return cmpStr(a, b);
  return a === b ? 0 : a < b ? -1 : 1;
}
export function pyLower(s) { return String(s).toLowerCase(); }
export function casefold(s) { return String(s).toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ'); }
export function pyRound(x) { // 銀行丸め（Python 3 の round(x)）
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}
export const pairKey = (name, ver) => `${name}\u0000${ver}`; // Python の (name, ver) キーの代わり

// ---- バージョン ----
export function vtuple(v) { return (String(v || '').match(/\d+/g) || []).map(Number); }
/** vtuple どうしの比較（Python のタプル比較：短い方が前） */
export function cmpVer(a, b) { return cmpTuple(vtuple(a), vtuple(b)); }
export function norm(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

// ---- 名前の正規化（旧 Python 版） ----
const NOISE = new RegExp(`\\((?:x64|x86|64-?bit|32-?bit|amd64|arm64)[^)]*\\)|${B}(?:x64|x86|amd64|arm64|64-?bit|32-?bit)${B}`, 'giu');
const VER = new RegExp(`${B}v?\\d+(?:\\.\\d+)+${B}|${B}(?:19|20)\\d\\d${B}`, 'gu');
const CORP_H = new RegExp(`${B}(?:corporation|corp|incorporated|inc|ltd|llc|gmbh|co|company|limited|the|foundation)${B}|株式会社|有限会社|\\(c\\)`, 'giu');

export function normName(s) {
  s = String(s || '').normalize('NFKC').toLowerCase();
  s = s.replace(NOISE, ' ').replace(VER, ' ').replace(CORP_H, ' ');
  return s.replace(/[^0-9a-z぀-ヿ一-鿿]/gu, '');
}
export function normVendor(s) {
  s = String(s || '').normalize('NFKC').toLowerCase();
  s = s.replace(CORP_H, ' ');
  return s.replace(/[^0-9a-z぀-ヿ一-鿿]/gu, '');
}

// ---- 発行元キー（旧 Python 版の pub_key） ----
const CORP_J = new RegExp(`(?:${B}(?:inc|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|ab|bv|sa|oy|plc|kk)${B}|株式会社|有限会社)`, 'giu');
export function pubKey(p) {
  let t = casefold(String(p || '').normalize('NFKC'));
  t = t.replace(CORP_J, ' ');
  return t.replace(/[^\p{L}\p{N}]+/gu, '');
}

// ---- 出力に MAC / IP を出さない掃除 ----
const MAC = new RegExp(`${B}(?<![0-9a-fA-F][-:])[0-9a-fA-F]{2}(?:[-:][0-9a-fA-F]{2}){5}(?![-:][0-9a-fA-F])${B}`, 'gu');
const IP = new RegExp(
  '(?<![\\d.])(?:(?:10\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])|169\\.254)\\.\\d{1,3}\\.\\d{1,3}' +
  '|192\\.168\\.\\d{1,3}(?:\\.\\d{1,3})?)(?!\\.?\\d)|' + B + '192\\.168\\.', 'gu');

export function scrub(o) {
  if (typeof o === 'string') return o.replace(MAC, '[mac]').replace(IP, '[ip]');
  if (Array.isArray(o)) return o.map(scrub);
  if (o && typeof o === 'object') {
    const r = {};
    for (const k of Object.keys(o)) r[k] = scrub(o[k]);
    return r;
  }
  return o;
}

// ---- JVN の文（旧 Python 版の jvn_note） ----
export const JVN_HOW = '提供元（メーカー）のサイトから最新版に更新してください。最新版なら、ふつうこれらの脆弱性は直っています。';

export function jvnNote(r, ver = null) {
  const v = ver && ver !== '-' ? `（${ver}）` : '';
  void v;
  const aff = r.aff || {};
  const lines = (ids) => ids.map((i) => `・${i}` + (aff[i] ? `：対象 ${aff[i]}` : '')).join('\n');
  const vv = ver && ver !== '-' ? `バージョン${ver}` : '入っているバージョン';
  if (r.status === 'bad') {
    const ids = (r.definite && r.definite.length ? r.definite : r.ids);
    return `この製品の脆弱性情報は直近2年で${r.count}件報告されており、${vv}には次の脆弱性が含まれています。\n` + lines(ids);
  }
  const more = r.count > r.ids.length ? `\n（ほか ${r.count - r.ids.length}件）` : '';
  return `この製品の脆弱性情報は直近2年で${r.count}件報告されています。${vv}が対象かどうかは、機械では判定できませんでした。\n` + lines(r.ids) + more;
}

/** インストール日 YYYYMMDD -> 表示用 */
export function swAge(d) {
  if (/^\d{8}$/.test(d || '')) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
  return d || '';
}
