// bluetooth.js: 旧 Python 版の bluetooth_items。近くの Bluetooth。MAC は facts に無い。
import { item } from './common.js';

const BT_GROUP = 'Bluetooth（近く）';
export { BT_GROUP };

const kidOf = (it) => {
  const k = {};
  for (const f of ['name', 'value', 'status', 'note', 'badge']) if (it[f] != null) k[f] = it[f];
  return k;
};

export function bluetoothItems(facts) {
  const bt = facts.bluetooth;
  if (!bt) return [];
  const out = [];
  if (!bt.ok) {
    const it = item('bt-sum', BT_GROUP, '近くの Bluetooth', '', 'unknown', bt.summary || (bt.error ? `Bluetooth は調べられませんでした（${bt.error}）` : 'Bluetooth は調べられませんでした。'), null, '');
    it.bt = true;
    return [it];
  }
  const devs = bt.devices || [];
  const sm = item('bt-sum', BT_GROUP, '近くの Bluetooth', `${devs.length}台`, bt.trackers ? 'warn' : 'unknown',
    (bt.summary ?? `近くに ${devs.length}台（うちペアリング済み ${bt.pairedNear ?? devs.filter((d) => d.paired).length}、追跡タグらしい物 ${bt.trackers ?? devs.filter((d) => d.tracker).length}）`) + '。接続もペアリングもせず、聞こえた電波だけを見ています。開くと一覧が出ます。', null, '');
  sm.bt = true;
  sm.icon = '📡';
  const kids = [];
  out.push(sm);
  devs.forEach((d, n) => {
    const maker = (d.makers || []).join('、');
    const name = d.name || d.pairedName || `名前なし（${maker || 'メーカー不明'}）`;
    const kinds = (d.kinds || []).join('、');
    const val = [kinds ? kinds : (d.name ? maker : ''), d.tier].filter(Boolean).join(' ');
    const bits = [];
    if (d.name && maker) bits.push('メーカー ' + maker);
    if (d.seenSec != null) bits.push(d.seenSec ? `${d.seenSec}秒見えていた` : '1回だけ見えた');
    if (d.rssi != null) bits.push(`電波 ${d.rssi}dBm`);
    if (d.connected) bits.push('接続中');
    if (d.tracker) bits.push(`追跡タグらしい（${d.tracker}）: ${d.trackerNote}`);
    else if (!d.paired && !d.name && !maker) bits.push('名前もメーカーも出していない機器');
    const st = d.tracker ? 'warn' : (d.paired ? 'ok' : 'unknown');
    const it = item(`bt-${n}`, BT_GROUP, name, val, st, bits.join(' ／ '), null, '');
    it.bt = true;
    if (d.paired) it.badge = 'ペアリング済み';
    if (st === 'warn') out.push(it); // 追跡タグらしい物は一覧に埋もれさせず、1行で出す
    kids.push(kidOf(it));
  });
  (bt.pairedAway || []).forEach((a, n) => {
    const it = item(`bt-away-${n}`, BT_GROUP, a.name, (a.kind || '') + (a.connected ? ' 接続中' : ' 近くでは聞こえず'), 'ok',
      'Windows に登録済み（ペアリング済み）。いまは電波が聞こえていません。', null, '');
    it.bt = true;
    it.badge = 'ペアリング済み';
    kids.push(kidOf(it));
  });
  const order = { warn: 0, ok: 1, unknown: 2 };
  sm.children = kids.slice().sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
  sm.value = `${kids.length}台`;
  return out;
}
