// lan.js: 旧 Python 版の lan_line / lan_items。env = { matcher, jvnN }。戻り値は [items, stats]
import { item, jvnNote, JVN_HOW } from './common.js';

export function lanLine(d) {
  const maker = d.maker;
  let model = d.model;
  if (d.modelNumber && !(model || '').includes(d.modelNumber)) model = model ? `${model} (${d.modelNumber})` : d.modelNumber;
  let base;
  const first = maker ? (maker.trim().split(/\s+/)[0] || '') : '';
  if (maker && model && model.toLowerCase().startsWith(first.toLowerCase())) base = model;
  else base = [maker, model].filter(Boolean).join(' ');
  return base || d.friendly || d.host || d.netbios || '不明な機器';
}

export function lanItems(facts, env) {
  const l = facts.lan || {};
  const r = facts.router || {};
  const devs = r.others || [];
  const m = env.matcher;
  const stats = { model: 0, makerOnly: 0, unknown: 0 };
  const kids = [], items = [];
  devs.forEach((d, i) => {
    if (d.model) stats.model += 1;
    else if (d.maker) stats.makerOnly += 1;
    else stats.unknown += 1;
    const name = lanLine(d);
    const kinds = (d.kinds || []).join('、');
    const hn = d.host || d.netbios;
    const bits = [
      hn ? 'ホスト名 ' + hn : '',
      d.server ? 'Server ' + d.server : '',
      d.title ? 'title ' + d.title : '',
      d.randomMac && !d.maker ? 'ランダム MAC（スマホ等の可能性）' : '',
    ].filter(Boolean);
    let st = 'unknown';
    if (d.model && m) {
      const rr = m.match(d.model, d.maker || '', '', { extraNames: [d.friendly || ''] });
      if (rr) {
        env.jvnN.lan += 1;
        st = rr.status === 'bad' ? 'bad' : 'warn';
        items.push(item(`jvn-lan-${i}`, 'LAN の機器', name, kinds || '-', st, jvnNote(rr), null, JVN_HOW));
        bits.push(jvnNote(rr));
      }
    }
    kids.push({ name, value: kinds || (!d.model ? '型番不明' : ''), status: st, note: bits.join(' ／ ') });
  });
  const n = devs.length;
  if (n || l.arpCount != null) {
    const row = item('lan', '他の機器', 'LAN の他の機器', `${n}台`, 'unknown',
      `LAN の他の機器 ${n}台（型番まで ${stats.model}台、メーカーだけ ${stats.makerOnly}台、不明 ${stats.unknown}台）。開くと一覧が出ます。`, null, '');
    row.children = kids;
    row.icon = '🌐';
    items.push(row);
  }
  return [items, stats];
}
