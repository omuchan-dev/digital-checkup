// peripherals.js: 旧 Python 版の peripheral_items。env = { ctx, today, matcher, jvnN }
import { item, normName, jvnNote, JVN_HOW, isoDays, validIso } from './common.js';

const OLD_YEARS = 5;
const SKIP_DATES = new Set(['2006-06-21']);

export function isMsStandard(d) {
  const prov = (d.driverProvider || '') + ' ' + (d.manufacturer || '');
  return /microsoft|\(標準|標準システム/i.test(prov) || SKIP_DATES.has(d.driverDate);
}

export function driverYears(d, today) {
  const ds = d.driverDate;
  if (!ds || isMsStandard(d)) return null;
  const s = String(ds).slice(0, 10);
  if (!validIso(s)) return null;
  const days = isoDays(today, s);
  return days >= OLD_YEARS * 365 ? Math.floor(days / 365) : null;
}

export function peripheralItems(facts, env) {
  const today = env.today;
  const p = facts.peripherals || {};
  const devs = p.items || [];
  const m = env.matcher;
  const items = [], kids = [];
  const old = new Map();
  devs.forEach((d, i) => {
    const name = d.name || '（名前なし）';
    let st = 'unknown';
    const notes = [];
    if (d.status === 'Error' || d.status === 'Degraded') {
      st = 'warn';
      notes.push(`機器の状態がエラーです（${d.status}）。`);
      items.push(item(`dev-${i}`, '周辺機器', name, d.class || '-', 'warn', `機器の状態がエラーです（${d.status}）。`, null,
        '接続やドライバーを確認してください。使っていなければ対応不要です。'));
    }
    const y = driverYears(d, today);
    if (y !== null) {
      st = 'warn';
      notes.push(`ドライバが${y}年更新されていない（${d.driverDate}）。`);
      const key = JSON.stringify([d.driverProvider || d.manufacturer || '', d.driverVersion || '', d.driverDate ?? null]);
      if (!old.has(key)) old.set(key, []);
      old.get(key).push([name, y]);
    }
    const r = m ? m.match(name, d.manufacturer || d.driverProvider || '', d.driverVersion || '') : null;
    if (r) {
      st = r.status === 'bad' ? 'bad' : (st !== 'bad' ? 'warn' : st);
      env.jvnN.devices += 1;
      notes.push(jvnNote(r));
      items.push(item(`jvn-dev-${i}`, '周辺機器', name, d.manufacturer || d.class || '-', r.status === 'bad' ? 'bad' : 'warn',
        jvnNote(r, d.driverVersion), null, JVN_HOW));
    }
    const drv = [d.driverProvider, d.driverVersion, d.driverDate ? `（${d.driverDate}）` : ''].filter(Boolean).join(' ');
    kids.push({
      name, value: d.class || '-', status: st === 'bad' || st === 'warn' ? st : 'unknown',
      note: [...(drv ? ['ドライバ ' + drv] : []), ...notes].filter(Boolean).join(' '),
    });
  });
  for (const [key, lst] of old) {
    const [prov, ver, date] = JSON.parse(key);
    const y = lst[0][1];
    const nm = lst[0][0] + (lst.length > 1 ? ` ほか${lst.length - 1}台` : '');
    items.push(item('drv-' + normName(prov + ver).slice(0, 30) + (date || ''), '周辺機器', nm,
      [prov, ver].filter(Boolean).join(' ') || '-', 'warn', `ドライバが${y}年更新されていない（${date}）。`, null,
      'メーカーのサイトで新しいドライバがあるか確認してください。動作に問題が無ければ急ぎではありません。'));
  }
  if (devs.length) {
    const row = item('dev-all', '周辺機器', '周辺機器', `${devs.length}台`, 'unknown',
      `周辺機器 ${devs.length}台。開くと一覧が出ます。\nドライバの更新がある場合は、「オプションの更新を開く」から更新できます。`, null, '');
    row.children = kids;
    row.icon = '🖱️';
    items.push(row);
  }
  return items;
}
