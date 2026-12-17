// browsers.js: 旧 Python 版の browser_items ＋ 旧 Python 版の check_browsers の判定部分（latestMajor・behind・status は ctx.eol から作り直す）。
import { item, MAP } from './common.js';

const NAMES = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' };
const majorOf = (v) => { const m = /^(\d+)/.exec(v || ''); return m ? parseInt(m[1], 10) : null; };

function latestMajor(eol, product) {
  const data = eol && eol[product];
  if (!data) return undefined;
  let best = null;
  for (const c of data) { const n = majorOf(String(c.cycle ?? '')); if (n !== null && (best === null || n > best)) best = n; }
  return best;
}

export function judgeBrowser(b, ctx) {
  const ref = b.browser === 'firefox' ? 'firefox' : 'chrome';
  const lat = latestMajor(ctx && ctx.eol, ref);
  if (lat === undefined) return { latestMajor: b.latestMajor ?? null, behind: b.behind ?? null, status: b.status };
  const cur = majorOf(b.version);
  if (cur === null || lat === null) return { latestMajor: lat, behind: null, status: 'unk' };
  const behind = Math.max(lat - cur, 0);
  return { latestMajor: lat, behind, status: behind <= 1 ? 'ok' : behind <= 3 ? 'warn' : 'ng' };
}

export function browserItems(facts, ctx) {
  const out = [];
  for (const b0 of (facts.browsers || {}).items || []) {
    if (!b0.installed) continue;
    const b = { ...b0, ...judgeBrowser(b0, ctx) };
    const st = MAP[b.status] || 'unknown';
    let note;
    if (b.behind == null) note = '最新のバージョンを確認できませんでした。';
    else if (b.behind === 0) note = '最新です。';
    else note = `最新（${b.latestMajor}）より ${b.behind} バージョン古いです。`;
    const how = st !== 'ok' ? '設定のバージョン情報から更新できます。' : '';
    const nm = NAMES[b.browser] || b.browser;
    out.push(item('browser-' + b.browser, 'ブラウザ', nm, `${nm} ${b.version ?? ''}`, st, note, null, how));
  }
  return out;
}
