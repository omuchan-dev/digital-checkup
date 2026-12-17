// windows.js: 旧 Python 版の windows_items ＋ 旧 Python 版の check_windows の判定部分。
// facts.windows は「生の値」（os, build, displayVersion, edition, ubr, cycle）。cycle と ctx.eol があれば判定は JS で作り直す。
// 無ければ facts に付いている status / summary / eol をそのまま使う。
import { item, MAP, judgeEol, daysTo } from './common.js';

function judgeFromEol(w, ctx) {
  const data = ctx && ctx.eol && ctx.eol.windows;
  const label = `${w.os} ${w.displayVersion} (build ${w.build}.${w.ubr})`;
  if (!data) return null;
  const row = data.find((c) => String(c.cycle ?? '').toLowerCase() === w.cycle);
  if (!row) return { status: 'unk', summary: `${label}: endoflife.date に周期 ${w.cycle} が無い` };
  const eol = row.eol;
  if (eol === false || eol == null) return { status: 'ok', summary: `${label}: サポート終了日の予定なし`, eol };
  if (typeof eol !== 'string') return { status: 'unk', summary: `${label}: 終了日を引けず（TypeError）` };
  const days = daysTo(eol, ctx.today);
  if (days < 0) return { status: 'ng', summary: `${label}: サポート終了済み（${eol}、${-days}日前）`, eol };
  if (days <= 180) return { status: 'warn', summary: `${label}: サポート終了まで ${days}日（${eol}）`, eol };
  return { status: 'ok', summary: `${label}: サポート終了まで ${days}日（${eol}）`, eol };
}

export function windowsItems(facts, ctx) {
  let w = facts.windows || {};
  if (w.cycle) {
    const j = judgeFromEol(w, ctx);
    if (j) w = { ...w, ...j };
  }
  const st = MAP[w.status] || 'unknown';
  let value;
  if (w.os) {
    value = `${w.os} ${w.displayVersion ?? ''}`.trim();
    if (w.build) value += `（build ${w.build}.${w.ubr ?? 'None'}）`;
  } else value = '不明';
  const eol = typeof w.eol === 'string' ? w.eol : null;
  const summary = w.summary || '';
  const i = summary.indexOf(': ');
  const note = (i < 0 ? summary : summary.slice(i + 2)) || '判定できませんでした。';
  const how = {
    bad: 'Windows を新しいバージョンへ更新するか、更新できない PC は買い替えを検討してください。',
    warn: '期限までに Windows の新しいバージョンへ更新してください。',
    ok: '', unknown: '設定 > システム > バージョン情報でバージョンを確認してください。',
  }[st];
  return [item('os', 'OS', 'OS', value, st, note, eol, how)];
}
